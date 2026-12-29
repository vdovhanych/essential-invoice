import { expenseVatBreakdown, expenseVatTotals } from '../utils/expenseVat';
import { roundMoney } from '../utils/money';
import { validDate } from './vatFiling';
import type { FilingMetadata, TaxBucket } from './vatFilingTypes';

export interface ExtractedExpense {
  supplierName: string | null;
  supplierIco: string | null;
  supplierInvoiceNumber: string | null;
  issueDate: string | null;
  dueDate: string | null;
  currency: 'CZK' | 'EUR' | null;
  amount: number | null;
  vatRate: number | null;
  total: number | null;
  description: string | null;
  supplierVatId: string | null;
  supplierCountry: string | null;
  taxPoint: string | null;
  receivedDate: string | null;
  vatAmount: number | null;
  vatBreakdown: TaxBucket[] | null;
  classification: FilingMetadata['classification'] | null;
  documentKind: FilingMetadata['documentKind'] | null;
  assetKind: FilingMetadata['assetKind'] | null;
  assetUseDate: string | null;
  reverseChargeCode: string | null;
  exchangeRate: number | null;
  checkAmounts: boolean;
}

export const expensePrompt = `Read the seller's invoice or receipt. Return one JSON object. Use null for missing or uncertain fields.
supplierName, supplierIco (8 digit Czech IČO), supplierVatId (seller's DIČ with prefix), supplierCountry (ISO alpha-2). Never use buyer identifiers.
supplierInvoiceNumber (preserve leading zeros), description (summary in the document language, up to 100 characters).
Dates are YYYY-MM-DD. issueDate, dueDate, taxPoint (DUZP or actual supply date), receivedDate (explicit date the buyer received the document). Never substitute the issue, payment, due or delivery date for a missing receipt date. Do not copy issueDate into taxPoint unless explicitly indicated.
currency (CZK or EUR), amount (total base excluding VAT), vatAmount (total VAT charged), total (gross before subtracting payments), vatRate (percentage for a single rate, null for multiple rates).
vatBreakdown is an array of {rate, base, tax} from the VAT recap, once per rate, in invoice currency. Preserve supplier rounding. Do not double count line items, convert currencies, compute self-assessed VAT, or invent missing tax. Use 0 for explicitly untaxed amounts. exchangeRate only when an explicit CZK per EUR rate is shown.
documentKind: ordinary, advance, correction or other.
classification: domestic for standard Czech VAT, nonpayer_domestic only for an explicitly Czech non-VAT seller, domestic_reverse_charge for explicit domestic reverse charge, eu_service for cross-border EU B2B services subject to reverse charge, unsupported for other regimes. Zero VAT alone does not establish a regime. reverseChargeCode only if printed.
assetKind: car, movable or immovable only for an actual identifiable asset acquisition, never for repairs, rentals, fuel or instalments. assetUseDate only for an explicit commissioning date. Do not decide deductibility, business use, claim period or eligibility at registration.`;

const string = (v: unknown, limit: number) =>
  typeof v === 'string' && v.trim().length <= limit ? v.trim() || null : null;
const date = (v: unknown) => validDate(v) ? v : null;
const money = (v: unknown) =>
  typeof v === 'number' && v >= 0 && v <= 9999999999 && roundMoney(v) === v ? v : null;
function choice<const T extends string>(v: unknown, options: readonly T[]): T | null {
  return typeof v === 'string' && options.includes(v as T) ? v as T : null;
}

// Treat everything from the model as untrusted. Never pass through review
// fields such as deduction, registrationClaim, or reviewedFingerprint.
export function parseExpenseExtraction(text: string): ExtractedExpense | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(match[0]);
  } catch {
    return null;
  }
  const ico = string(raw.supplierIco, 20)?.replace(/\s/g, '');
  const vatId = string(raw.supplierVatId, 32)?.replace(/\s/g, '').toUpperCase();
  const country = string(raw.supplierCountry, 2)?.toUpperCase();
  const amount = money(raw.amount);
  const vatAmount = money(raw.vatAmount);
  const total = money(raw.total);
  const vatRate = money(raw.vatRate);
  const currency = choice(raw.currency, ['CZK', 'EUR']);
  let checkAmounts = (raw.currency != null && !currency) ||
    [raw.amount, raw.total, raw.vatAmount, raw.vatRate].some(n => n != null && money(n) == null) ||
    (vatRate != null && ![0, 12, 21].includes(vatRate));
  let buckets: TaxBucket[] | null = null;
  const single = amount != null && vatRate != null && vatAmount != null
    ? [{ rate: vatRate, base: amount, tax: vatAmount }] : null;
  if (raw.vatBreakdown != null || single) {
    try {
      const proposed = expenseVatBreakdown(raw.vatBreakdown ?? single);
      const totals = expenseVatTotals(proposed);
      if (totals.amount <= 0 || !money(totals.amount) || !money(totals.total) ||
          (amount != null && totals.amount !== amount) ||
          (vatAmount != null && totals.vatAmount !== vatAmount) ||
          (total != null && totals.total !== total) ||
          (vatRate != null && proposed.some(b => b.rate !== vatRate)) ||
          proposed.some(b => ![0, 12, 21].includes(b.rate) || (b.tax > 0 && (!b.rate || !b.base))) ||
          new Set(proposed.map(b => b.rate)).size !== proposed.length) {
        checkAmounts = true;
      } else {
        buckets = proposed;
      }
    } catch {
      checkAmounts = true;
    }
  } else if (amount != null || total != null || vatAmount != null) {
    // Do not let the editor's default 21% turn a missing rate into a charge.
    if (!amount || vatRate == null ||
        (total != null && roundMoney(amount + roundMoney(amount * vatRate / 100)) !== total)) {
      checkAmounts = true;
    }
  }
  const totals = buckets && expenseVatTotals(buckets);
  const result: ExtractedExpense = {
    supplierName: string(raw.supplierName, 300),
    supplierIco: ico && /^\d{8}$/.test(ico) ? ico : null,
    supplierVatId: vatId && /^[A-Z]{2}[A-Z0-9]{2,20}$/.test(vatId) ? vatId : null,
    supplierCountry: country && /^[A-Z]{2}$/.test(country) ? country : null,
    supplierInvoiceNumber: string(raw.supplierInvoiceNumber, 100),
    description: string(raw.description, 300),
    issueDate: date(raw.issueDate), dueDate: date(raw.dueDate), currency,
    taxPoint: date(raw.taxPoint), receivedDate: date(raw.receivedDate),
    classification: choice(raw.classification, ['domestic', 'nonpayer_domestic', 'eu_service', 'domestic_reverse_charge', 'unsupported']),
    documentKind: choice(raw.documentKind, ['ordinary', 'advance', 'correction', 'other']),
    assetKind: choice(raw.assetKind, ['car', 'movable', 'immovable']),
    assetUseDate: date(raw.assetUseDate),
    reverseChargeCode: string(raw.reverseChargeCode, 10),
    exchangeRate: currency === 'EUR' && typeof raw.exchangeRate === 'number' &&
      raw.exchangeRate > 0 && raw.exchangeRate < 10000 ? raw.exchangeRate : null,
    checkAmounts,
    amount: checkAmounts ? null : totals?.amount ?? amount,
    vatRate: checkAmounts ? null : buckets ? (buckets.length === 1 ? buckets[0].rate : null) : vatRate,
    vatAmount: checkAmounts ? null : totals?.vatAmount ?? vatAmount,
    vatBreakdown: checkAmounts ? null : buckets,
    total: checkAmounts ? null : totals?.total ?? total,
  };
  return Object.values(result).some(v => v != null && v !== false) ? result : null;
}
