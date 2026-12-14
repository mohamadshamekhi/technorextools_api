import { ConflictException, BadRequestException } from '@nestjs/common';
import type { UserRepository } from '../access/repositories/user.repository';
import type { ProductVariantRepository } from '../catalog/repositories/product-variant.repository';
import type { AppSettingsService } from '../content/app-settings.service';
import type { OrderRepository } from '../orders/repositories/order.repository';
import type { SparePartRepository } from '../spare-parts/repositories/spare-part.repository';
import { computeTotals, formatInvoiceNumber, jalaliYear, lineTotal } from './invoice.math';
import { createInvoiceSchema, invoiceLineSchema, invoicePartySchema } from './invoices.schemas';
import { InvoicesService } from './invoices.service';
import type { InvoiceCounterRepository } from './repositories/invoice-counter.repository';
import type { InvoiceRepository } from './repositories/invoice.repository';

const ID = (c: string) => c.repeat(24);

describe('invoice.math', () => {
  it('computes line totals, discounts, 10% VAT and total', () => {
    const lines = [
      { qty: 2, unitPrice: 100_000, discount: 10_000 },
      { qty: 1, unitPrice: 50_000, discount: 0 },
    ];
    expect(lineTotal(lines[0]!)).toBe(190_000);
    // subtotal 250k, discounts 10k + 20k extra, shipping 30k → taxable 250k → VAT 25k
    expect(computeTotals(lines, 20_000, 30_000)).toEqual({
      subtotal: 250_000,
      discountAmount: 30_000,
      taxAmount: 25_000,
      total: 275_000,
    });
  });

  it('never lets discounts exceed the subtotal', () => {
    const t = computeTotals([{ qty: 1, unitPrice: 1000, discount: 0 }], 5000, 0);
    expect(t.discountAmount).toBe(1000);
    expect(t.total).toBe(0);
  });

  it('formats Jalali-year numbers', () => {
    expect(jalaliYear(new Date('2026-12-08T10:00:00Z'))).toBe(1405);
    // Nowruz boundary in Tehran time
    expect(jalaliYear(new Date('2027-03-20T22:00:00Z'))).toBe(1406);
    expect(formatInvoiceNumber('proforma', 1405, 12)).toBe('PF-1405-00012');
    expect(formatInvoiceNumber('invoice', 1405, 3)).toBe('INV-1405-00003');
  });
});

describe('invoices.schemas', () => {
  it('requires title + unitPrice on a free-text line', () => {
    const r = invoiceLineSchema.safeParse({ qty: 1, title: 'خدمات نصب' });
    expect(r.success).toBe(false);
    expect(invoiceLineSchema.safeParse({ qty: 1, title: 'خدمات', unitPrice: 5 }).success).toBe(
      true,
    );
    expect(invoiceLineSchema.safeParse({ qty: 1, variantId: ID('a') }).success).toBe(true);
  });

  it('rejects an invalid buyer mobile / postal code', () => {
    const r = createInvoiceSchema.safeParse({
      kind: 'proforma',
      customer: { name: 'علی', mobile: '123', postalCode: '1' },
      items: [{ qty: 1, title: 'x', unitPrice: 1 }],
    });
    expect(r.success).toBe(false);
    if (!r.success) {
      const keys = r.error.issues.map((i) => i.path.join('.'));
      expect(keys).toEqual(expect.arrayContaining(['customer.mobile', 'customer.postalCode']));
    }
  });
});

function make() {
  const store = new Map<string, Record<string, unknown>>();
  let n = 0;
  const invoices = {
    create: jest.fn().mockImplementation((d: Record<string, unknown>) => {
      n += 1;
      const row = {
        id: ID(String(n)),
        status: 'issued',
        convertedInvoiceId: null,
        cancelledAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...d,
      };
      store.set(row.id, row);
      return Promise.resolve(row);
    }),
    findById: jest.fn().mockImplementation((id: string) => Promise.resolve(store.get(id) ?? null)),
    findLiveForOrder: jest.fn().mockResolvedValue(null),
    update: jest.fn().mockImplementation((id: string, d: object) => {
      const row = { ...store.get(id), ...d };
      store.set(id, row);
      return Promise.resolve(row);
    }),
    transition: jest
      .fn()
      .mockImplementation((id: string, from: string, d: Record<string, unknown>) => {
        const row = store.get(id);
        if (!row || row.status !== from) return Promise.resolve(false);
        store.set(id, { ...row, ...d });
        return Promise.resolve(true);
      }),
  };
  const counters = { next: jest.fn().mockResolvedValue(7) };
  const settings = {
    getStrings: jest.fn().mockResolvedValue({ site_title: 'تکنورکس', invoice_seller_name: '' }),
  };
  const variants = {
    findManyForInvoice: jest.fn().mockResolvedValue([
      {
        id: ID('a'),
        sku: 'DR-1',
        colorName: 'آبی',
        priceOverride: null,
        product: { title: 'دریل', basePrice: 1_000_000 },
      },
    ]),
  };
  const spareParts = { findManyForInvoice: jest.fn().mockResolvedValue([]) };
  const orders = { findByNumber: jest.fn() };
  const users = { findById: jest.fn().mockResolvedValue({ id: ID('u'), fullName: 'کاربر' }) };
  const svc = new InvoicesService(
    invoices as unknown as InvoiceRepository,
    counters as unknown as InvoiceCounterRepository,
    settings as unknown as AppSettingsService,
    variants as unknown as ProductVariantRepository,
    spareParts as unknown as SparePartRepository,
    orders as unknown as OrderRepository,
    users as unknown as UserRepository,
  );
  return { svc, invoices, orders };
}

const baseInput = {
  kind: 'proforma' as const,
  customer: { name: 'شرکت نمونه' },
  items: [{ variantId: ID('a'), qty: 2, unit: 'عدد', discount: 0 }],
  extraDiscount: 0,
  shippingCost: 0,
};

describe('InvoicesService', () => {
  it('fills catalog lines and snapshots seller + 10% VAT', async () => {
    const { svc } = make();
    const v = await svc.create(baseInput, ID('f'));
    expect(v.number).toMatch(/^PF-\d{4}-00007$/);
    expect(v.items[0]).toMatchObject({ title: 'دریل - آبی', sku: 'DR-1', unitPrice: 1_000_000 });
    expect(v.seller.name).toBe('تکنورکس');
    expect(v).toMatchObject({ subtotal: 2_000_000, taxAmount: 200_000, total: 2_200_000 });
    expect(v.publicToken).toHaveLength(32);
  });

  it('honours a custom VAT percent, 0 = no VAT, and carries it through edit + convert', async () => {
    const { svc } = make();
    const none = await svc.create({ ...baseInput, taxPercent: 0 }, ID('f'));
    expect(none).toMatchObject({ taxPercent: 0, taxAmount: 0, total: 2_000_000 });
    const nine = await svc.create({ ...baseInput, taxPercent: 9 }, ID('f'));
    expect(nine).toMatchObject({ taxPercent: 9, taxAmount: 180_000, total: 2_180_000 });
    const edited = await svc.update(nine.id, { taxPercent: 0 });
    expect(edited).toMatchObject({ taxPercent: 0, taxAmount: 0, total: 2_000_000 });
    const inv = await svc.convert(none.id, ID('f'));
    expect(inv).toMatchObject({ taxPercent: 0, taxAmount: 0 });
  });

  it('rejects an unknown catalog item', async () => {
    const { svc } = make();
    await expect(
      svc.create(
        { ...baseInput, items: [{ ...baseInput.items[0]!, variantId: ID('b') }] },
        ID('f'),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('converts a proforma once and marks it converted', async () => {
    const { svc, invoices } = make();
    const pf = await svc.create(baseInput, ID('f'));
    const inv = await svc.convert(pf.id, ID('f'));
    expect(inv.kind).toBe('invoice');
    expect(inv.sourceProformaId).toBe(pf.id);
    const after = await svc.getById(pf.id);
    expect(after).toMatchObject({ status: 'converted', convertedInvoiceId: inv.id });
    await expect(svc.convert(pf.id, ID('f'))).rejects.toBeInstanceOf(ConflictException);
    expect(invoices.create).toHaveBeenCalledTimes(2);
  });

  it('refuses to edit a final invoice', async () => {
    const { svc } = make();
    const inv = await svc.create({ ...baseInput, kind: 'invoice' }, ID('f'));
    await expect(svc.update(inv.id, { note: 'x' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('issues a final invoice only for a paid order, once', async () => {
    const { svc, orders, invoices } = make();
    const order = {
      id: ID('o'),
      orderNumber: 'TX-1',
      status: 'pending_payment',
      userId: ID('u'),
      discountAmount: 0,
      shippingCost: 50_000,
      address: {
        receiverName: 'رضا',
        receiverMobile: '09120000000',
        province: 'تهران',
        city: 'تهران',
        fullAddress: 'خیابان ۱',
        postalCode: '1234567890',
      },
      items: [
        {
          variantId: ID('a'),
          sparePartId: null,
          productTitle: 'دریل',
          sku: 'DR-1',
          qty: 1,
          unitPrice: 500_000,
        },
      ],
    };
    orders.findByNumber.mockResolvedValue(order);
    await expect(svc.fromOrder('TX-1', { kind: 'invoice' }, ID('f'))).rejects.toBeInstanceOf(
      ConflictException,
    );
    order.status = 'paid';
    const v = await svc.fromOrder('TX-1', { kind: 'invoice' }, ID('f'));
    expect(v).toMatchObject({ orderNumber: 'TX-1', subtotal: 500_000, taxAmount: 55_000 });
    expect(v.customer).toMatchObject({ name: 'رضا', postalCode: '1234567890' });

    invoices.findLiveForOrder.mockResolvedValue({ id: v.id, number: v.number });
    await expect(svc.fromOrder('TX-1', { kind: 'invoice' }, ID('f'))).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('cancels only an issued document', async () => {
    const { svc } = make();
    const pf = await svc.create(baseInput, ID('f'));
    expect((await svc.cancel(pf.id)).status).toBe('cancelled');
    await expect(svc.cancel(pf.id)).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('invoicePartySchema digits', () => {
  it('accepts Persian/Arabic digits and normalizes them to Latin', () => {
    const r = invoicePartySchema.safeParse({
      name: 'خریدار',
      nationalId: '۲۱۳۰۷۰۲۹۲۹',
      mobile: '۰۹۱۲۱۲۳۴۵۶۷',
      phone: '۰۱۱۴۴۲۳۳۱۳۰',
      postalCode: '٤٦١٦١٦٩٥٥٢',
    });
    expect(r.success).toBe(true);
    expect(r.success && r.data).toMatchObject({
      nationalId: '2130702929',
      mobile: '09121234567',
      phone: '01144233130',
      postalCode: '4616169552',
    });
  });

  it('treats an empty code as absent but still rejects a malformed one', () => {
    expect(invoicePartySchema.safeParse({ name: 'خریدار', postalCode: ' ' }).success).toBe(true);
    expect(invoicePartySchema.safeParse({ name: 'خریدار', postalCode: '۱۲۳' }).success).toBe(false);
  });
});
