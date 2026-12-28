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
