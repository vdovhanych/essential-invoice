import { describe, expect, it, vi } from 'vitest';
import { flatTaxEnabled } from './vatStatus';

describe('flat tax tracking and Czech VAT registration', () => {
  const payer = { vat_payer: true, pausalni_dan_enabled: true, vat_filing_status: 'payer' };
  const midyear = { ...payer, vat_effective_from: '2026-07-14' };

  it('preserves existing tracking only through the mid-year transition', () => {
    expect(flatTaxEnabled(midyear, '2026-07-13', false)).toBe(true);
    expect(flatTaxEnabled(midyear, '2026-07-14', false)).toBe(false);
    expect(flatTaxEnabled(midyear, '2026-07-14')).toBe(true);
    expect(flatTaxEnabled(midyear, '2026-12-31')).toBe(true);
    expect(flatTaxEnabled(midyear, '2027-01-01')).toBe(false);
  });

  it('ends tracking at a January 1 start in Prague even without a profile write', () => {
    const scheduled = { ...payer, vat_effective_from: '2027-01-01' };
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-31T22:59:59Z'));
      expect(flatTaxEnabled(scheduled)).toBe(true);
      vi.setSystemTime(new Date('2026-12-31T23:00:00Z'));
      expect(flatTaxEnabled(scheduled)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves old conflicts and respects identified persons and opt-outs', () => {
    expect(flatTaxEnabled({ vat_payer: true, pausalni_dan_enabled: true })).toBe(false);
    expect(flatTaxEnabled({ ...midyear, vat_filing_status: 'identified' }, '2026-07-14', false)).toBe(true);
    expect(flatTaxEnabled({ ...midyear, pausalni_dan_enabled: false }, '2026-07-14')).toBe(false);
  });
});
