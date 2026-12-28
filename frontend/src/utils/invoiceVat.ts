import type { LineItem } from './money';

interface Registration {
  vatPayer?: boolean;
  companyDic?: string;
  vatFilingStatus?: 'payer' | 'identified' | 'nonpayer' | null;
  vatFilingEffectiveFrom?: string | null;
}

// A scheduled registration also needs access to prepare the first return.
export function showVatNavigation(user: Registration | null | undefined) {
  return !!user?.vatPayer || user?.vatFilingStatus === 'payer' || user?.vatFilingStatus === 'identified';
}

export function payerAtTaxPoint(user: Registration | null, taxPoint: string) {
  if (!user?.vatFilingStatus || !user.vatFilingEffectiveFrom) return user?.vatPayer !== false;
  return user.vatFilingStatus === 'payer' && taxPoint >= user.vatFilingEffectiveFrom;
}

export function pragueDate(daysAhead = 0) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date());
  const date = new Date(today);
  date.setUTCDate(date.getUTCDate() + daysAhead);
  return date.toISOString().slice(0, 10);
}

export function needsVatReview(user: Registration | null, taxPoint: string, items: LineItem[], defaultRate: number) {
  if (!user?.vatFilingStatus || !taxPoint) return false;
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
