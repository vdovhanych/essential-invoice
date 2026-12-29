const pragueDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' });

export function todayInPrague() {
  return pragueDate.format(new Date());
}

// The stored flag is also used by installations without a dated registration.
// Never apply today's status retroactively when rendering older invoices.
export function vatStatusOn(
  user: { vat_filing_status?: string | null; vat_effective_from?: string | null },
  fallbackPayer: boolean,
  taxPoint = todayInPrague(),
) {
  if (!user.vat_filing_status || !user.vat_effective_from) return fallbackPayer ? 'payer' : 'nonpayer';
  if (taxPoint < user.vat_effective_from) return 'nonpayer';
  return user.vat_filing_status;
}

export interface TaxSettings {
  vat_payer: boolean;
  vat_filing_status?: string | null;
  vat_effective_from?: string | null;
  pausalni_dan_enabled: boolean;
}

// The tracker may continue through the year of a mid-year VAT registration.
// Evaluate every time so a scheduled start or New Year needs no database job.
export function flatTaxEnabled(user: TaxSettings, today = todayInPrague(), alreadyEnabled = user.pausalni_dan_enabled) {
  if (!user.pausalni_dan_enabled) return false;
  if (vatStatusOn(user, user.vat_payer, today) !== 'payer') return true;
  return alreadyEnabled && user.vat_filing_status === 'payer' && !!user.vat_effective_from &&
    user.vat_effective_from > `${today.slice(0, 4)}-01-01`;
}
