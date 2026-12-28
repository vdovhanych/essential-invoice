import { roundMoney } from '../utils/money';
import type { FilingMetadata, TaxBucket } from './vatFilingTypes';

export const claimsVat = (m: FilingMetadata) =>
  m.deduction === 'full' || m.deduction === 'partial';

export function validBusinessPercent(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value < 100
  );
}

// Work in haléře so a half haléř always rounds up, including for large invoices.
const share = (amount: number, numerator: number, denominator: number) =>
  Math.round((Math.round(amount * 100) * numerator) / denominator) / 100;

export function filingAmounts(
  buckets: TaxBucket[],
  m: FilingMetadata,
  rate: number,
) {
  const groups = new Map<number, TaxBucket>();
  for (const bucket of buckets) {
    const base = roundMoney(bucket.base * rate);
    const tax =
      m.classification === 'domestic'
        ? roundMoney(bucket.tax * rate)
        : roundMoney((base * bucket.rate) / 100);
    const group = groups.get(bucket.rate) ?? {
      rate: bucket.rate,
      base: 0,
      tax: 0,
    };
    group.base = roundMoney(group.base + base);
    group.tax = roundMoney(group.tax + tax);
    groups.set(bucket.rate, group);
  }

  const percent =
    m.deduction === 'partial'
      ? validBusinessPercent(m.businessPercent)
        ? m.businessPercent
        : 0
      : 100;
  const amounts = Array.from(groups.values(), (bucket) => ({
    ...bucket,
    inputBase: share(bucket.base, percent, 100),
    inputTax: share(bucket.tax, percent, 100),
  }));
  let deductibleTax = roundMoney(
    amounts.reduce((sum, a) => sum + a.inputTax, 0),
  );
  // §79(6), §78d(2): include the registration year. This adjustment is
  // specific to row 45. Row 47 reports the asset itself at the §75 share.
  if (
    m.registrationClaim &&
    m.assetKind &&
    m.assetUseDate &&
    m.registrationDate
  ) {
    const years = m.assetKind === 'immovable' ? 10 : 5;
    const elapsed = Math.max(
      0,
      Number(m.registrationDate.slice(0, 4)) -
        Number(m.assetUseDate.slice(0, 4)),
    );
    deductibleTax = share(deductibleTax, Math.max(0, years - elapsed), years);
  }
  return { amounts, deductibleTax };
}

// A registration deduction requires an explicit confirmation of business
// property at registration. Never infer eligibility from recorded VAT alone.
export function validRegistrationClaim(
  m: FilingMetadata,
  effectiveFrom: string,
) {
  if (
    m.registrationDate !== effectiveFrom ||
    m.taxPoint >= effectiveFrom ||
    m.classification !== 'domestic' ||
    m.counterpartyType !== 'business' ||
    !claimsVat(m) ||
    m.claimPeriod !== effectiveFrom.slice(0, 7)
  )
    return false;
  const year = Number(effectiveFrom.slice(0, 4));
  const since = (years: number) =>
    String(year - years) + effectiveFrom.slice(4);
  if (m.registrationClaim === 'investment') {
    // §79(2) applies only to inputs forming part of an unfinished fixed asset.
    return (
      !!m.assetKind &&
      !!m.assetUseDate &&
      m.assetUseDate >= since(1) &&
      m.taxPoint >= since(5)
    );
  }
  return m.registrationClaim === 'property' && m.taxPoint >= since(1);
}
