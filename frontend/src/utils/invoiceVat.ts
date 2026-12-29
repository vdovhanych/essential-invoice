import type { LineItem } from './money';

interface Registration {
  vatPayer?: boolean;
  companyDic?: string;
  vatFilingStatus?: 'payer' | 'identified' | 'nonpayer' | null;
  vatFilingEffectiveFrom?: string | null;
}

// Includes scheduled registrations so the first return can be prepared in advance.
export function hasPayerRegistration(user: Registration | null | undefined) {
  return !!user?.vatPayer || user?.vatFilingStatus === 'payer';
}

export function showVatFeatures(user: Registration | null | undefined) {
  return hasPayerRegistration(user) || user?.vatFilingStatus === 'identified';
}

export function payerAtTaxPoint(user: Registration | null, taxPoint: string) {
  if (!user?.vatFilingStatus || !user.vatFilingEffectiveFrom) return !!user?.vatPayer;
  return user.vatFilingStatus === 'payer' && taxPoint >= user.vatFilingEffectiveFrom;
}

// A mid-year VAT registration can preserve existing flat-tax tracking until year end.
export function flatTaxAvailability(user: Registration | null | undefined, today = pragueDate()) {
  if (!payerAtTaxPoint(user ?? null, today)) return 'available';
  const start = user?.vatFilingStatus === 'payer' && user.vatFilingEffectiveFrom;
  return start && start > `${today.slice(0, 4)}-01-01` ? 'transition' : 'blocked';
}

// Keep recorded tax and special treatments visible even after a registration change.
export function invoiceVatMode(user: Registration | null, items: LineItem[], defaultRate: number, payer = user?.vatPayer) {
  if (payer || items.some(item =>
    (item.vatTreatment && item.vatTreatment !== 'standard') || Number(item.vatRate ?? defaultRate) > 0
  )) return 'visible';
  return showVatFeatures(user) ? 'optional' : 'hidden';
}

export function pragueDate(daysAhead = 0) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date());
  const date = new Date(today);
  date.setUTCDate(date.getUTCDate() + daysAhead);
  return date.toISOString().slice(0, 10);
}

export function needsVatReview(user: Registration | null, taxPoint: string, items: LineItem[], defaultRate: number) {
  if (!user || !taxPoint) return false;
  const payer = payerAtTaxPoint(user, taxPoint);
  const identified = user.vatFilingStatus === 'identified' && !!user.vatFilingEffectiveFrom &&
    taxPoint >= user.vatFilingEffectiveFrom;
  return (payer && !user.companyDic?.trim()) || items.some(item => {
    if (item.vatTreatment === 'eu_service') return (!payer && !identified) || !user.companyDic?.trim();
    if (item.vatTreatment === 'reverse_charge') return !payer;
    if (item.vatTreatment === 'exempt') return false;
    return (Number(item.vatRate ?? defaultRate) > 0) !== payer;
  });
}
