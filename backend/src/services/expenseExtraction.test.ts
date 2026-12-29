import { describe, expect, it } from 'vitest';
import { parseExpenseExtraction } from './expenseExtraction';

const mixed = {
  supplierVatId: ' cz 00000027 ', supplierCountry: 'cz', supplierInvoiceNumber: '00042',
  issueDate: '2026-08-01', taxPoint: '2026-07-31', receivedDate: '2026-08-03',
  currency: 'CZK', amount: 150, vatAmount: 26.99, total: 176.99,
  vatBreakdown: [{ rate: 21, base: 100, tax: 20.99 }, { rate: 12, base: 50, tax: 6 }],
  classification: 'domestic', documentKind: 'ordinary',
};
const parse = (data: object) => parseExpenseExtraction(JSON.stringify(data));

describe('expense extraction', () => {
  it('keeps printed amounts, seller identity, distinct dates and one line per rate', () => {
    expect(parse(mixed)).toMatchObject({
      ...mixed, supplierVatId: 'CZ00000027', supplierCountry: 'CZ', vatRate: null, checkAmounts: false,
    });
  });
  it('preserves supplier rounding for a single rate without a recap', () => {
    expect(parse({ amount: 100, total: 120.99, vatRate: 21, vatAmount: 20.99 }))
      .toMatchObject({ vatBreakdown: [mixed.vatBreakdown[0]], checkAmounts: false });
  });
  it('never promotes model decisions or fabricates a receipt, tax point or commissioning date', () => {
    const data = parse({
      issueDate: '2026-08-01', assetKind: 'car', assetUseDate: '2026-09-31', receivedDate: 'yesterday',
      registrationClaim: 'property', deduction: 'full', deductibleTax: 200, businessPercent: 100,
      reviewedFingerprint: 'forged', classification: 'guess', documentKind: 'invoice',
    });
    expect(data).toMatchObject({ assetKind: 'car', assetUseDate: null, classification: null, documentKind: null,
      receivedDate: null, taxPoint: null });
    for (const key of ['registrationClaim', 'deduction', 'deductibleTax', 'businessPercent', 'reviewedFingerprint'])
      expect(data).not.toHaveProperty(key);
  });
  it.each([
    { total: 177 }, { amount: 180 }, { vatAmount: 27 }, { vatRate: 21 }, { currency: 'USD' },
    { vatBreakdown: [{ rate: 21, base: 150, tax: -1 }] },
    { vatBreakdown: [{ rate: 0, base: 150, tax: 26.99 }] },
    { vatBreakdown: [{ rate: 21, base: 100, tax: 20.99 }, { rate: 21, base: 50, tax: 6 }] },
  ])('flags inconsistent money and still returns document identifiers for %j', patch => {
    expect(parse({ ...mixed, ...patch })).toMatchObject({
      supplierInvoiceNumber: '00042', checkAmounts: true, amount: null, vatRate: null,
      vatAmount: null, total: null, vatBreakdown: null,
    });
  });
  it('keeps reverse charge separate from a nonpayer and does not invent supplier VAT', () => {
    const rc = { classification: 'domestic_reverse_charge', reverseChargeCode: '4', currency: 'EUR',
      exchangeRate: 25.123, amount: 100, vatAmount: 0, vatRate: 0, total: 100 };
    expect(parse(rc)).toMatchObject({ ...rc, checkAmounts: false, vatBreakdown: [{ rate: 0, base: 100, tax: 0 }] });
    expect(parse({ amount: 100, vatAmount: 0, vatRate: 0 })).toMatchObject({ classification: null });
  });
  it('does not silently apply the default rate to an unknown amount or rate', () => {
    expect(parse({ amount: 150 })).toMatchObject({ checkAmounts: true, amount: null });
    expect(parse({ amount: 150, vatRate: 19 })).toMatchObject({ checkAmounts: true, vatRate: null });
  });
  it('rejects unusable results', () => {
    expect(parseExpenseExtraction('{bad}')).toBeNull();
    expect(parse({ deduction: 'full' })).toBeNull();
  });
});
