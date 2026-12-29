import { describe, expect, it } from 'vitest';
import { profile } from '../test/fixtures/vatFiling';
import { expenseDeduction } from './expenseDeduction';

const expense = {
  id: 'expense', expense_number: 'N1', supplier_invoice_number: 'FV-1', currency: 'CZK', status: 'unpaid',
  delivery_date: '2026-07-31', issue_date: '2026-08-01', due_date: '2026-08-20',
  amount: '1000.00', vat_amount: '210.00', total: '1210.00', vat_rate: 21,
};
const full = { classification: 'domestic', deduction: 'full', receivedDate: '2026-08-03', claimPeriod: '2026-08' };
const none = { ...full, deduction: 'none', claimPeriod: '' };

describe('domestic VAT review on expense creation', () => {
  it('distinguishes declining deductible VAT from buying from a nonpayer', () => {
    expect(expenseDeduction(expense, profile, true, none)).toMatchObject({ deduction: 'none', deductibleTax: 0 });
    const nonpayer = { ...none, classification: 'nonpayer_domestic' };
    expect(() => expenseDeduction(expense, profile, true, nonpayer)).toThrow('nonpayer_tax');
    const withoutVat = { ...expense, vat_rate: 0, vat_amount: 0, total: expense.amount, supplier_invoice_number: null };
    expect(expenseDeduction(withoutVat, profile, true, nonpayer)).toMatchObject({ ...nonpayer, deductibleTax: 0 });
  });

  it('uses the confirmed EUR tax-point rate, checks the supplier VAT ID against the converted total and keeps the source', () => {
    const eur = { ...expense, currency: 'EUR', exchange_rate: 26 };
    const claim = { ...full, exchangeRate: 24.5, exchangeRateDate: expense.delivery_date, exchangeRateSource: 'cnb' };
    expect(() => expenseDeduction(eur, profile, true, claim)).toThrow('cz_vat_required');
    const input = { ...claim, vatId: ' cz 00000027 ' };
    expect(() => expenseDeduction(eur, profile, true, { ...input, exchangeRateDate: expense.issue_date })).toThrow('exchange_rate');
    expect(expenseDeduction(eur, profile, true, input)).toMatchObject({
      deductibleTax: 5145, vatId: 'CZ00000027', exchangeRate: 24.5, exchangeRateSource: 'cnb',
    });
  });

  it('applies the profile frequency, registration and approval checks', () => {
    const quarterly = { ...profile, frequency: 'quarterly' } as const;
    const claim = { ...full, claimPeriod: '2026-Q3' };
    expect(() => expenseDeduction(expense, quarterly, true, claim)).toThrow('registration_monthly');
    const earlier = { ...quarterly, effectiveFrom: '2025-01-01' };
    expect(() => expenseDeduction(expense, earlier, true, claim)).toThrow('quarterly_approval');
    const approved = { ...earlier, quarterlyApprovalYear: 2026 };
    expect(() => expenseDeduction(expense, approved, true, full)).toThrow('claim_period');
    expect(expenseDeduction(expense, approved, true, claim).deductibleTax).toBe(210);
    expect(() => expenseDeduction(expense, { ...profile, effectiveFrom: '2026-08-01' }, true, full)).toThrow('tax_point');
  });

  it('validates a registration claim and calculates the car deduction using the saved profile', () => {
    const payer = { ...profile, effectiveFrom: '2027-01-15' };
    const claim = { ...full, assetKind: 'car', assetUseDate: '2026-08-03', registrationClaim: 'property',
      registrationDate: payer.effectiveFrom, claimPeriod: '2027-01' };
    expect(expenseDeduction(expense, payer, true, claim)).toMatchObject({ ...claim, deductibleTax: 168 });
    expect(() => expenseDeduction(expense, payer, true, { ...claim, registrationDate: '2027-01-01' }))
      .toThrow('registration_claim');
    expect(() => expenseDeduction(expense, payer, true, { ...claim, claimPeriod: '2027-02' }))
      .toThrow('registration_claim');
    expect(() => expenseDeduction(expense, payer, true, { ...claim, receivedDate: '2027-02-01' }))
      .toThrow('claim_period');
  });

  it('enforces the same asset dates and unsupported car limit as the filing review', () => {
    const car = { ...expense, amount: 3000000, vat_amount: 630000, total: 3630000 };
    const claim = { ...full, assetKind: 'car', vatId: 'CZ00000027' };
    expect(() => expenseDeduction(car, profile, true, { ...claim, assetUseDate: '2026-07-01' })).toThrow('asset_details');
    expect(() => expenseDeduction(car, profile, true, { ...claim, assetUseDate: '2026-08-01' })).toThrow('vehicle_limit');
  });
});
