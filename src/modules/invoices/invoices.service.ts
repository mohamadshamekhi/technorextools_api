import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  Invoice,
  InvoiceKind,
  InvoiceLine,
  InvoiceParty,
  OrderStatus,
  Prisma,
} from '@prisma/client';
import { UserRepository } from '../access/repositories/user.repository';
import { ProductVariantRepository } from '../catalog/repositories/product-variant.repository';
import { AppSettingsService } from '../content/app-settings.service';
import { OrderRepository } from '../orders/repositories/order.repository';
import { SparePartRepository } from '../spare-parts/repositories/spare-part.repository';
import {
  INVOICE_TAX_PERCENT,
  computeTotals,
  formatInvoiceNumber,
  jalaliYear,
  lineTotal,
} from './invoice.math';
import type {
  CreateInvoiceInput,
  FromOrderInput,
  InvoiceLineInput,
  InvoicePartyInput,
  ListInvoicesQuery,
  UpdateInvoiceInput,
} from './invoices.schemas';
import { InvoiceCounterRepository } from './repositories/invoice-counter.repository';
import { InvoiceRepository } from './repositories/invoice.repository';

type Party = InvoiceParty;
type Line = InvoiceLine;

/** A final invoice is only issued for an order whose money has actually been received. */
const INVOICEABLE_ORDER: ReadonlySet<OrderStatus> = new Set([
  'paid',
  'processing',
  'shipped',
  'delivered',
]);
/** A proforma can be issued for any order that's still alive. */
const DEAD_ORDER: ReadonlySet<OrderStatus> = new Set(['cancelled', 'abandoned', 'payment_failed']);

export const INVOICE_KIND_LABELS: Record<InvoiceKind, string> = {
  proforma: 'پیش‌فاکتور',
  invoice: 'فاکتور فروش',
};
export const INVOICE_STATUS_LABELS: Record<Invoice['status'], string> = {
  issued: 'صادر شده',
  converted: 'تبدیل به فاکتور شده',
  cancelled: 'باطل شده',
};

export interface InvoiceLineView {
  variantId: string | null;
  sparePartId: string | null;
  title: string;
  sku: string | null;
  unit: string;
  qty: number;
  unitPrice: number;
  discount: number;
  lineTotal: number;
}

/** Everything the printable document needs — shared by the admin and public views. */
export interface InvoicePublicView {
  kind: InvoiceKind;
  kindLabel: string;
  number: string;
  status: Invoice['status'];
  statusLabel: string;
  seller: Party;
  customer: Party;
  items: InvoiceLineView[];
  subtotal: number;
  discountAmount: number;
  shippingCost: number;
  taxPercent: number;
  taxAmount: number;
  total: number;
  note: string | null;
  attachment: string | null;
  orderNumber: string | null;
  issuedAt: Date;
  validUntil: Date | null;
  cancelledAt: Date | null;
}

export interface InvoiceView extends InvoicePublicView {
  id: string;
  publicToken: string;
  extraDiscount: number;
  orderId: string | null;
  userId: string | null;
  sourceProformaId: string | null;
  convertedInvoiceId: string | null;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Proforma (پیش‌فاکتور) and final sales invoice (فاکتور فروش). Each document is a
 * self-contained snapshot — seller, buyer, lines and totals are frozen at issue time,
 * so later catalog / settings / order edits never change an issued document.
 */
@Injectable()
export class InvoicesService {
  constructor(
    private readonly invoices: InvoiceRepository,
    private readonly counters: InvoiceCounterRepository,
    private readonly settings: AppSettingsService,
    private readonly variants: ProductVariantRepository,
    private readonly spareParts: SparePartRepository,
    private readonly orders: OrderRepository,
    private readonly users: UserRepository,
  ) {}

  async list(query: ListInvoicesQuery) {
    const where: Prisma.InvoiceWhereInput = {};
    if (query.kind) where.kind = query.kind;
    if (query.status) where.status = query.status;
    if (query.search) {
      const contains = query.search;
      where.OR = [
        { number: { contains, mode: 'insensitive' } },
        { orderNumber: { contains, mode: 'insensitive' } },
        { customer: { is: { name: { contains, mode: 'insensitive' } } } },
        { customer: { is: { companyName: { contains, mode: 'insensitive' } } } },
        { customer: { is: { mobile: { contains } } } },
      ];
    }
    const { items, total } = await this.invoices.paginate(where, query.skip, query.take);
    return { items: items.map((i) => this.toView(i)), total, skip: query.skip, take: query.take };
  }

  async getById(id: string): Promise<InvoiceView> {
    return this.toView(await this.mustFind(id));
  }

  /** Public, token-addressed read for the customer's printable link. */
  async getPublic(token: string): Promise<InvoicePublicView> {
    const invoice = await this.invoices.findByPublicToken(token);
    if (!invoice) throw new NotFoundException('فاکتور یافت نشد');
    return this.toPublicView(invoice);
  }

  async create(input: CreateInvoiceInput, actorId: string): Promise<InvoiceView> {
    if (input.userId && !(await this.users.findById(input.userId))) {
      throw new BadRequestException('کاربر انتخاب‌شده یافت نشد');
    }
    const items = await this.resolveLines(input.items);
    return this.toView(
      await this.issue({
        kind: input.kind,
        userId: input.userId ?? null,
        customer: this.party(input.customer),
        items,
        extraDiscount: input.extraDiscount,
        shippingCost: input.shippingCost,
        taxPercent: input.taxPercent ?? INVOICE_TAX_PERCENT,
        note: input.note ?? null,
        attachment: input.attachment ?? null,
        validUntil: input.kind === 'proforma' ? (input.validUntil ?? null) : null,
        createdById: actorId,
      }),
    );
  }

  /** Edits an `issued` proforma in place (number and link stay the same). */
  async update(id: string, input: UpdateInvoiceInput): Promise<InvoiceView> {
    const current = await this.mustFind(id);
    if (current.kind !== 'proforma') {
      throw new ConflictException('فاکتور نهایی قابل ویرایش نیست؛ آن را باطل و دوباره صادر کنید');
    }
    if (current.status !== 'issued') {
      throw new ConflictException('فقط پیش‌فاکتور صادرشده قابل ویرایش است');
    }
    if (input.userId && !(await this.users.findById(input.userId))) {
      throw new BadRequestException('کاربر انتخاب‌شده یافت نشد');
    }
    const items = input.items ? await this.resolveLines(input.items) : current.items;
    const extraDiscount = input.extraDiscount ?? current.extraDiscount;
    const shippingCost = input.shippingCost ?? current.shippingCost;
    const taxPercent = input.taxPercent ?? current.taxPercent;
    const totals = computeTotals(items, extraDiscount, shippingCost, taxPercent);

    const data: Prisma.InvoiceUpdateInput = {
      items: { set: items },
      extraDiscount,
      shippingCost,
      taxPercent,
      ...totals,
    };
    if (input.customer) data.customer = { set: this.party(input.customer) };
    if (input.userId !== undefined) data.userId = input.userId;
    if (input.note !== undefined) data.note = input.note || null;
    if (input.attachment !== undefined) data.attachment = input.attachment || null;
    if (input.validUntil !== undefined) data.validUntil = input.validUntil;
    return this.toView(await this.invoices.update(id, data));
  }

  /** Issues a proforma / invoice from a storefront order — one live document per order per kind. */
  async fromOrder(orderNumber: string, input: FromOrderInput, actorId: string) {
    const order = await this.orders.findByNumber(orderNumber);
    if (!order) throw new NotFoundException('سفارش یافت نشد');
    if (input.kind === 'invoice' && !INVOICEABLE_ORDER.has(order.status)) {
      throw new ConflictException('فاکتور نهایی فقط برای سفارش پرداخت‌شده صادر می‌شود');
    }
    if (input.kind === 'proforma' && DEAD_ORDER.has(order.status)) {
      throw new ConflictException('برای سفارش لغوشده پیش‌فاکتور صادر نمی‌شود');
    }
    const existing = await this.invoices.findLiveForOrder(order.id, input.kind);
    if (existing) {
      throw new ConflictException({
        message: `برای این سفارش قبلاً ${INVOICE_KIND_LABELS[input.kind]} ${existing.number} صادر شده است`,
        details: { code: 'invoice_exists', invoiceId: existing.id, number: existing.number },
      });
    }

    const user = await this.users.findById(order.userId);
    const customer = this.party({
      name: order.address.receiverName || user?.fullName || 'مشتری',
      mobile: order.address.receiverMobile || user?.mobile,
      postalCode: order.address.postalCode,
      address: [order.address.province, order.address.city, order.address.fullAddress]
        .filter(Boolean)
        .join('، '),
      ...input.customer,
    });
    const items: Line[] = order.items.map((it) => ({
      variantId: it.variantId,
      sparePartId: it.sparePartId,
      title: it.productTitle,
      sku: it.sku,
      unit: 'عدد',
      qty: it.qty,
      unitPrice: it.unitPrice,
      discount: 0,
      lineTotal: it.qty * it.unitPrice,
    }));

    return this.toView(
      await this.issue({
        kind: input.kind,
        orderId: order.id,
        orderNumber: order.orderNumber,
        userId: order.userId,
        customer,
        items,
        extraDiscount: order.discountAmount,
        shippingCost: order.shippingCost,
        note: input.note ?? null,
        attachment: input.attachment ?? null,
        validUntil: null,
        createdById: actorId,
      }),
    );
  }

  /** Turns an issued proforma into a final invoice (new INV number, same lines and buyer). */
  async convert(id: string, actorId: string): Promise<InvoiceView> {
    const proforma = await this.mustFind(id);
    if (proforma.kind !== 'proforma') throw new ConflictException('این سند پیش‌فاکتور نیست');
    if (proforma.status !== 'issued') {
      throw new ConflictException('این پیش‌فاکتور قبلاً تبدیل یا باطل شده است');
    }
    // Claim the proforma first (compare-and-set) so a double click can't mint two invoices.
    if (!(await this.invoices.transition(id, 'issued', { status: 'converted' }))) {
      throw new ConflictException('این پیش‌فاکتور قبلاً تبدیل یا باطل شده است');
    }
    let invoice: Invoice;
    try {
      invoice = await this.issue({
        kind: 'invoice',
        orderId: proforma.orderId,
        orderNumber: proforma.orderNumber,
        userId: proforma.userId,
        customer: proforma.customer,
        items: proforma.items,
        extraDiscount: proforma.extraDiscount,
        shippingCost: proforma.shippingCost,
        taxPercent: proforma.taxPercent,
        note: proforma.note,
        attachment: proforma.attachment,
        validUntil: null,
        sourceProformaId: proforma.id,
        createdById: actorId,
      });
    } catch (err) {
      await this.invoices.transition(id, 'converted', { status: 'issued' });
      throw err;
    }
    await this.invoices.update(id, { convertedInvoiceId: invoice.id });
    return this.toView(invoice);
  }

  async cancel(id: string): Promise<InvoiceView> {
    const current = await this.mustFind(id);
    if (current.status !== 'issued') {
      throw new ConflictException('فقط سند صادرشده قابل ابطال است');
    }
    const won = await this.invoices.transition(id, 'issued', {
      status: 'cancelled',
      cancelledAt: new Date(),
    });
    if (!won) throw new ConflictException('وضعیت سند تغییر کرده است؛ صفحه را تازه کنید');
    return this.getById(id);
  }

  // ---------------------------------------------------------------------------

  private async issue(args: {
    kind: InvoiceKind;
    orderId?: string | null;
    orderNumber?: string | null;
    userId: string | null;
    customer: Party;
    items: Line[];
    extraDiscount: number;
    shippingCost: number;
    /** defaults to INVOICE_TAX_PERCENT (order-based documents) */
    taxPercent?: number;
    note: string | null;
    attachment?: string | null;
    validUntil: Date | null;
    sourceProformaId?: string;
    createdById: string;
  }): Promise<Invoice> {
    const issuedAt = new Date();
    const year = jalaliYear(issuedAt);
    const seq = await this.counters.next(`${args.kind}-${year}`);
    const taxPercent = args.taxPercent ?? INVOICE_TAX_PERCENT;
    const totals = computeTotals(args.items, args.extraDiscount, args.shippingCost, taxPercent);
    return this.invoices.create({
      kind: args.kind,
      number: formatInvoiceNumber(args.kind, year, seq),
      publicToken: randomBytes(24).toString('base64url'),
      orderId: args.orderId ?? null,
      orderNumber: args.orderNumber ?? null,
      userId: args.userId,
      seller: await this.sellerSnapshot(),
      customer: args.customer,
      items: args.items,
      extraDiscount: args.extraDiscount,
      shippingCost: args.shippingCost,
      taxPercent,
      ...totals,
      note: args.note,
      attachment: args.attachment ?? null,
      validUntil: args.validUntil,
      sourceProformaId: args.sourceProformaId ?? null,
      issuedAt,
      createdById: args.createdById,
    });
  }

  /** Catalog lines take title/sku/price from the catalog unless the admin overrode them. */
  private async resolveLines(lines: InvoiceLineInput[]): Promise<Line[]> {
    const variantIds = [...new Set(lines.flatMap((l) => (l.variantId ? [l.variantId] : [])))];
    const partIds = [...new Set(lines.flatMap((l) => (l.sparePartId ? [l.sparePartId] : [])))];
    const [variants, parts] = await Promise.all([
      this.variants.findManyForInvoice(variantIds),
      this.spareParts.findManyForInvoice(partIds),
    ]);
    const variantById = new Map(variants.map((v) => [v.id, v]));
    const partById = new Map(parts.map((p) => [p.id, p]));

    return lines.map((l) => {
      let title = l.title;
      let sku = l.sku ?? null;
      let unitPrice = l.unitPrice;
      if (l.variantId) {
        const v = variantById.get(l.variantId);
        if (!v) throw new BadRequestException('یکی از کالاهای انتخاب‌شده یافت نشد');
        title ??= v.colorName ? `${v.product.title} - ${v.colorName}` : v.product.title;
        sku ??= v.sku;
        unitPrice ??= v.priceOverride ?? v.product.basePrice;
      } else if (l.sparePartId) {
        const p = partById.get(l.sparePartId);
        if (!p) throw new BadRequestException('یکی از قطعات انتخاب‌شده یافت نشد');
        title ??= p.title;
        sku ??= p.partNumber;
        unitPrice ??= p.price;
      }
      const price = unitPrice ?? 0;
      if (l.discount > l.qty * price) {
        throw new BadRequestException(`تخفیف ردیف «${title}» از مبلغ آن بیشتر است`);
      }
      return {
        variantId: l.variantId ?? null,
        sparePartId: l.sparePartId ?? null,
        title: title ?? '',
        sku,
        unit: l.unit,
        qty: l.qty,
        unitPrice: price,
        discount: l.discount,
        lineTotal: lineTotal({ qty: l.qty, unitPrice: price, discount: l.discount }),
      };
    });
  }

  private async sellerSnapshot(): Promise<Party> {
    const s = await this.settings.getStrings([
      'site_title',
      'invoice_seller_name',
      'invoice_seller_national_id',
      'invoice_seller_economic_code',
      'invoice_seller_registration_no',
      'invoice_seller_phone',
      'invoice_seller_mobile',
      'invoice_seller_instagram',
      'invoice_seller_postal_code',
      'invoice_seller_address',
    ]);
    return {
      name: s.invoice_seller_name || s.site_title,
      companyName: null,
      mobile: s.invoice_seller_mobile || null,
      instagram: s.invoice_seller_instagram || null,
      nationalId: s.invoice_seller_national_id || null,
      economicCode: s.invoice_seller_economic_code || null,
      registrationNo: s.invoice_seller_registration_no || null,
      phone: s.invoice_seller_phone || null,
      postalCode: s.invoice_seller_postal_code || null,
      address: s.invoice_seller_address || null,
    };
  }

  private party(p: Partial<InvoicePartyInput> & { name: string }): Party {
    return {
      name: p.name,
      companyName: p.companyName ?? null,
      nationalId: p.nationalId ?? null,
      economicCode: p.economicCode ?? null,
      registrationNo: p.registrationNo ?? null,
      mobile: p.mobile ?? null,
      phone: p.phone ?? null,
      postalCode: p.postalCode ?? null,
      address: p.address ?? null,
      instagram: null,
    };
  }

  private async mustFind(id: string): Promise<Invoice> {
    const invoice = /^[a-f0-9]{24}$/i.test(id) ? await this.invoices.findById(id) : null;
    if (!invoice) throw new NotFoundException('سند یافت نشد');
    return invoice;
  }

  toPublicView(i: Invoice): InvoicePublicView {
    return {
      kind: i.kind,
      kindLabel: INVOICE_KIND_LABELS[i.kind],
      number: i.number,
      status: i.status,
      statusLabel: INVOICE_STATUS_LABELS[i.status],
      seller: i.seller,
      customer: i.customer,
      items: i.items,
      subtotal: i.subtotal,
      discountAmount: i.discountAmount,
      shippingCost: i.shippingCost,
      taxPercent: i.taxPercent,
      taxAmount: i.taxAmount,
      total: i.total,
      note: i.note,
      attachment: i.attachment,
      orderNumber: i.orderNumber,
      issuedAt: i.issuedAt,
      validUntil: i.validUntil,
      cancelledAt: i.cancelledAt,
    };
  }

  toView(i: Invoice): InvoiceView {
    return {
      ...this.toPublicView(i),
      id: i.id,
      publicToken: i.publicToken,
      extraDiscount: i.extraDiscount,
      orderId: i.orderId,
      userId: i.userId,
      sourceProformaId: i.sourceProformaId,
      convertedInvoiceId: i.convertedInvoiceId,
      createdById: i.createdById,
      createdAt: i.createdAt,
      updatedAt: i.updatedAt,
    };
  }
}
