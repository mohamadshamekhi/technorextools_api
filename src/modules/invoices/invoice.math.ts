/** Pure invoice arithmetic and numbering — no I/O, unit-tested. All money is integer Toman. */

/** Default VAT (مالیات بر ارزش افزوده) percent; manual documents may override it (0 = no VAT). Snapshotted as `taxPercent`. */
export const INVOICE_TAX_PERCENT = 10;

export interface LineInput {
  qty: number;
  unitPrice: number;
  /** whole-line discount, Toman */
  discount: number;
}

export interface InvoiceTotals {
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  total: number;
}

/** qty × unitPrice − discount, floored at 0 (a discount can't make a line negative). */
export function lineTotal(line: LineInput): number {
  return Math.max(0, line.qty * line.unitPrice - line.discount);
}

/**
 * subtotal = Σ qty × unitPrice; discountAmount = Σ line discounts + extraDiscount;
 * tax is taken on (subtotal − discounts + shipping), rounded to the Toman.
 */
export function computeTotals(
  lines: LineInput[],
  extraDiscount: number,
  shippingCost: number,
  taxPercent: number = INVOICE_TAX_PERCENT,
): InvoiceTotals {
  const subtotal = lines.reduce((sum, l) => sum + l.qty * l.unitPrice, 0);
  const lineDiscounts = lines.reduce((sum, l) => sum + (l.qty * l.unitPrice - lineTotal(l)), 0);
  const discountAmount = Math.min(subtotal, lineDiscounts + extraDiscount);
  const taxable = subtotal - discountAmount + shippingCost;
  const taxAmount = Math.round((taxable * taxPercent) / 100);
  return { subtotal, discountAmount, taxAmount, total: taxable + taxAmount };
}

/** Jalali year (Asia/Tehran) of a moment, e.g. 1405. */
export function jalaliYear(at: Date): number {
  const part = new Intl.DateTimeFormat('en-US-u-ca-persian', {
    year: 'numeric',
    timeZone: 'Asia/Tehran',
  })
    .formatToParts(at)
    .find((p) => p.type === 'year');
  return Number(part?.value);
}

export const NUMBER_PREFIX = { proforma: 'PF', invoice: 'INV' } as const;

/** PF-1405-00012 / INV-1405-00012 */
export function formatInvoiceNumber(
  kind: keyof typeof NUMBER_PREFIX,
  year: number,
  seq: number,
): string {
  return `${NUMBER_PREFIX[kind]}-${year}-${String(seq).padStart(5, '0')}`;
}
