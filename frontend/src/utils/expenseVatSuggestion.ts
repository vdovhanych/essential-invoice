import type { ExtractedExpense } from '../context/AIContext';
import type { FilingDocument, FilingMetadata, FilingProfile } from '../types/vatFiling';
import { availableFilingPeriods, periodForDate } from './vatFilingForm';

// Only facts and suggestions travel to the editor. The model never supplies a
// deduction, business-use share, confirmation or a verified fingerprint.
export function vatSuggestion(data: ExtractedExpense) {
  const { supplierVatId, supplierCountry, taxPoint, receivedDate, classification, documentKind,
    assetKind, assetUseDate, reverseChargeCode, exchangeRate, currency } = data;
  return { supplierVatId, supplierCountry, taxPoint, receivedDate, classification, documentKind,
    assetKind, assetUseDate, reverseChargeCode, exchangeRate, currency };
}
export type VatSuggestion = ReturnType<typeof vatSuggestion>;

export function suggestedMetadata(ai: VatSuggestion, doc: FilingDocument, current: FilingMetadata): FilingMetadata {
  const taxPoint = ai.taxPoint || doc.metadata?.taxPoint || doc.deliveryDate || '';
  const vatId = ai.supplierVatId || current.vatId || doc.clientVatId || '';
  const prefix = vatId.slice(0, 2).toUpperCase();
  const country = ai.supplierCountry || (prefix === 'EL' ? 'GR' : prefix) || current.country;
  const rate = doc.currency === 'EUR' && ai.currency === 'EUR' && taxPoint && ai.exchangeRate;
  return {
    ...current,
    classification: ai.classification ?? 'unsupported',
    documentKind: ai.documentKind ?? 'other',
    country, vatId,
    taxPoint, receivedDate: doc.metadata?.receivedDate || doc.receivedDate || ai.receivedDate || '',
    assetKind: ai.assetKind || undefined,
    assetUseDate: ai.assetKind && ai.assetUseDate || undefined,
    reverseChargeCode: ai.reverseChargeCode || '',
    deduction: 'unknown', deductibleTax: 0, businessPercent: undefined, claimPeriod: '',
    registrationClaim: undefined, registrationDate: undefined, reviewedFingerprint: '',
    exchangeRate: rate || 0, exchangeRateDate: rate ? taxPoint : '', exchangeRateSource: 'recorded',
  };
}

export function suggestedPeriod(m: FilingMetadata, profile?: FilingProfile | null) {
  if (!profile || !m.taxPoint || !m.receivedDate || m.taxPoint < profile.effectiveFrom) return '';
  const day = m.classification === 'domestic' && m.receivedDate > m.taxPoint ? m.receivedDate : m.taxPoint;
  const period = periodForDate(day, profile.frequency);
  return availableFilingPeriods(profile).includes(period) ? period : '';
}

export function registrationOption(taxPoint: string, registration: string) {
  if (!taxPoint || taxPoint >= registration) return '';
  const since = String(Number(registration.slice(0, 4)) - 1) + registration.slice(4);
  return taxPoint >= since ? 'property' : '';
}
