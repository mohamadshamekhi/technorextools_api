import { InvoiceKind, InvoiceStatus } from '@prisma/client';
import { z } from 'zod';

const objectIdSchema = z.string().length(24, 'شناسه نامعتبر است');
const tomanSchema = z.coerce.number().int().min(0, 'مبلغ نمی‌تواند منفی باشد');
/** Persian (۰-۹) / Arabic (٠-٩) digits → Latin, so a Persian keyboard passes the regexes. */
export const toLatinDigits = (v: string): string =>
  v.replace(/[۰-۹٠-٩]/g, (d) => String(d.charCodeAt(0) % 16));

/** Optional numeric-ish code: digits normalized, '' treated as absent. */
const optDigits = (schema: z.ZodString) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? toLatinDigits(v).trim() || undefined : v),
    schema.optional(),
  );

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

export const invoicePartySchema = z.object({
  name: z.string().trim().min(2, 'نام خریدار الزامی است').max(120),
  companyName: optText(160),
  nationalId: optDigits(z.string().regex(/^\d{10,11}$/, 'کد/شناسه ملی باید ۱۰ یا ۱۱ رقم باشد')),
  economicCode: optDigits(z.string().max(20)),
  registrationNo: optDigits(z.string().max(20)),
  mobile: optDigits(z.string().regex(/^09\d{9}$/, 'شماره موبایل نامعتبر است')),
  phone: optDigits(z.string().max(20)),
  postalCode: optDigits(z.string().regex(/^\d{10}$/, 'کد پستی باید ۱۰ رقم باشد')),
  address: optText(500),
});
export type InvoicePartyInput = z.infer<typeof invoicePartySchema>;

/**
 * A line is either a catalog item (`variantId` / `sparePartId` — title, sku and price
 * are filled from the catalog unless overridden) or a free-text line (`title` + `unitPrice`).
 */
export const invoiceLineSchema = z
  .object({
    variantId: objectIdSchema.optional(),
    sparePartId: objectIdSchema.optional(),
    title: optText(300),
    sku: optText(80),
    unit: z.string().trim().min(1).max(20).default('عدد'),
    qty: z.coerce.number().int().min(1, 'تعداد باید حداقل ۱ باشد').max(100_000),
    unitPrice: tomanSchema.optional(),
    discount: tomanSchema.default(0),
  })
  .refine((l) => !(l.variantId && l.sparePartId), {
    message: 'هر ردیف فقط می‌تواند یک کالا داشته باشد',
    path: ['sparePartId'],
  })
  .refine((l) => l.variantId || l.sparePartId || (l.title && l.unitPrice !== undefined), {
    message: 'برای ردیف دستی عنوان و قیمت واحد الزامی است',
    path: ['title'],
  });
export type InvoiceLineInput = z.infer<typeof invoiceLineSchema>;

export const createInvoiceSchema = z.object({
  kind: z.nativeEnum(InvoiceKind),
  userId: objectIdSchema.optional(),
  customer: invoicePartySchema,
  items: z.array(invoiceLineSchema).min(1, 'حداقل یک ردیف لازم است').max(200),
  extraDiscount: tomanSchema.default(0),
  shippingCost: tomanSchema.default(0),
  /** VAT percent; 0 = no VAT (row hidden on the document). Omitted → INVOICE_TAX_PERCENT. */
  taxPercent: z
    .number()
    .int('درصد مالیات باید عدد صحیح باشد')
    .min(0)
    .max(100, 'درصد مالیات حداکثر ۱۰۰ است')
    .optional(),
  note: optText(2000),
  /** «پیوست» — free text */
  attachment: optText(200),
  /** proforma only — ignored on a final invoice */
  validUntil: z.coerce.date().optional(),
});
export type CreateInvoiceInput = z.infer<typeof createInvoiceSchema>;

/** Only an `issued` proforma is editable; final invoices are immutable (cancel + reissue). */
export const updateInvoiceSchema = createInvoiceSchema
  .omit({ kind: true })
  .partial()
  .extend({
    validUntil: z.coerce.date().nullable().optional(),
    // '' / null clears the field on edit
    note: z.string().trim().max(2000).nullable().optional(),
    attachment: z.string().trim().max(200).nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'هیچ فیلدی برای ویرایش ارسال نشده' });
export type UpdateInvoiceInput = z.infer<typeof updateInvoiceSchema>;

export const fromOrderSchema = z.object({
  kind: z.nativeEnum(InvoiceKind).default('invoice'),
  /** buyer overrides — default comes from the order's address / user */
  customer: invoicePartySchema.partial().optional(),
  note: optText(2000),
  attachment: optText(200),
});
export type FromOrderInput = z.infer<typeof fromOrderSchema>;

export const listInvoicesQuerySchema = z.object({
  kind: z.nativeEnum(InvoiceKind).optional(),
  status: z.nativeEnum(InvoiceStatus).optional(),
  search: z.string().trim().max(100).optional(),
  skip: z.coerce.number().int().min(0).default(0),
  take: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListInvoicesQuery = z.infer<typeof listInvoicesQuerySchema>;

export const publicTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32}$/, 'لینک نامعتبر است');
