import { normalizeDocument } from './vatFilingData';
import { periodBounds, reviewFiling, supportedPeriods, validDate } from './vatFiling';
import { filingAmounts, validBusinessPercent } from './vatDeduction';
import type { FilingMetadata, FilingProfile } from './vatFilingTypes';

export class ExpenseReviewError extends Error {}

function reject(code: string): never {
  throw new ExpenseReviewError(code);
}

// The shortcut is for ordinary domestic purchases. Use the full workspace
// for registration claims, reverse charge and other special regimes.
export function expenseDeduction(
  row: Record<string, unknown>, profile: FilingProfile | null, vatPayer: boolean, value: unknown,
): FilingMetadata {
  if (!profile || profile.status !== 'payer' || !vatPayer || !validDate(profile.effectiveFrom))
    reject('deduction_status');
  if (profile.personType !== 'individual') reject('individual_only');
  if (!value || typeof value !== 'object' || Array.isArray(value)) reject('deduction_decision');
  const input = value as Record<string, unknown>;
  const allowed = ['classification', 'deduction', 'businessPercent', 'receivedDate', 'claimPeriod',
    'vatId', 'exchangeRate', 'exchangeRateDate', 'exchangeRateSource', 'assetKind', 'assetUseDate'];
  if (Object.keys(input).some(k => !allowed.includes(k))) reject('deduction_decision');

  const d = normalizeDocument(row, 'received');
  const taxPoint = d.deliveryDate;
  if (!validDate(taxPoint) || taxPoint < profile.effectiveFrom ||
      taxPoint < supportedPeriods.from || taxPoint > supportedPeriods.to) reject('tax_point');
  if (!validDate(input.receivedDate)) reject('receipt_date');
  const { deduction, classification } = input;
  if (classification !== 'domestic' && classification !== 'nonpayer_domestic') reject('unsupported_classification');
  if (deduction !== 'full' && deduction !== 'partial' && deduction !== 'none') reject('deduction_decision');
  if (deduction === 'partial' ? !validBusinessPercent(input.businessPercent) : input.businessPercent !== undefined)
    reject('deduction_decision');
  const claim = deduction !== 'none';
  if (!claim && ((input.claimPeriod !== undefined && input.claimPeriod !== '') || input.assetKind)) reject('no_deduction');
  if (claim && (classification !== 'domestic' || d.tax <= 0)) reject('nonpayer_tax');
  if (input.vatId !== undefined && (typeof input.vatId !== 'string' || input.vatId.length > 150))
    reject('cz_vat_required');
  const { assetKind, assetUseDate } = input;
  if (assetKind !== undefined && assetKind !== 'movable' && assetKind !== 'car' && assetKind !== 'immovable')
    reject('asset_details');
  if (assetKind === undefined ? assetUseDate !== undefined : !validDate(assetUseDate))
    reject('asset_details');

  const foreign = d.currency === 'EUR' && classification === 'domestic';
  if (foreign && (input.exchangeRateDate !== taxPoint || typeof input.exchangeRate !== 'number' ||
      !Number.isFinite(input.exchangeRate) || input.exchangeRate <= 0)) reject('exchange_rate');
  if (input.exchangeRateSource !== undefined && input.exchangeRateSource !== 'recorded' && input.exchangeRateSource !== 'cnb')
    reject('exchange_rate');
  const exchangeRate = foreign ? Number(input.exchangeRate) : 1;
  const claimPeriod = typeof input.claimPeriod === 'string' ? input.claimPeriod : '';
  const period = claim ? claimPeriod : profile.frequency === 'quarterly'
    ? taxPoint.slice(0, 4) + '-Q' + Math.ceil(Number(taxPoint.slice(5, 7)) / 3)
    : taxPoint.slice(0, 7);
  try {
    const bounds = periodBounds(period);
    if (bounds.quarter !== (profile.frequency === 'quarterly') ||
        bounds.to < taxPoint || (claim && bounds.to < input.receivedDate)) reject('claim_period');
  } catch {
    reject('claim_period');
  }

  const metadata: FilingMetadata = {
    classification, country: 'CZ', counterpartyType: 'business', documentKind: 'ordinary',
    vatId: String(input.vatId ?? '').replace(/\s/g, '').toUpperCase(),
    taxPoint, receivedDate: input.receivedDate, reference: '', reverseChargeCode: '',
    deduction, deductibleTax: 0, claimPeriod,
    ...(deduction === 'partial' && { businessPercent: Number(input.businessPercent) }),
    ...(assetKind && { assetKind, assetUseDate: String(assetUseDate) }),
    exchangeRate, exchangeRateDate: foreign ? taxPoint : '',
    exchangeRateSource: foreign && input.exchangeRateSource === 'cnb' ? 'cnb' : 'recorded',
    reviewedFingerprint: d.fingerprint,
  };
  if (claim) metadata.deductibleTax = filingAmounts(d.buckets, metadata, exchangeRate).deductibleTax;

  // Run the same document, receipt, asset and supplier checks as the return.
  // Unrelated taxpayer contact fields can still be completed before filing.
  const review = reviewFiling({ profile, vatPayer, documents: [{ ...d, metadata }] }, period, 'DPHDP3');
  const issue = review.issues.find(i => i.severity === 'blocker' &&
    (i.documentId || ['frequency', 'registration_monthly', 'quarterly_approval'].includes(i.code)));
  if (issue) reject(issue.code);
  return metadata;
}
