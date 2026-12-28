import { describe, expect, it } from 'vitest';
import { doc, profile } from '../test/fixtures/vatFiling';
import { periodBounds, reviewFiling } from './vatFiling';
import { generateFilingXml, validateFilingXml } from './vatFilingXml';
import type {
  FilingDocument,
  FilingMetadata,
  FilingType,
  FilingReview,
} from './vatFilingTypes';

const payer = { ...profile, effectiveFrom: '2027-01-15' };
function january(
  documents: FilingDocument[],
  type: FilingType = 'DPHDP3',
  period = '2027-01',
) {
  return reviewFiling(
    { profile: payer, vatPayer: true, documents },
    period,
    type,
  );
}
const blockers = (r: FilingReview) =>
  r.issues.filter((i) => i.severity === 'blocker').map((i) => i.code);
async function checkedXml(r: FilingReview) {
  expect(blockers(r)).toEqual([]);
  const xml = generateFilingXml(r, payer, '2027-02-01');
  expect((await validateFilingXml(r.type, xml)).errors).toEqual([]);
  return xml;
}
function purchase(meta: Partial<FilingMetadata> = {}) {
  const d = doc({
    direction: 'received',
    id: 'purchase',
    status: 'paid',
    dueDate: '2027-01-31',
    paidAt: '2027-01-31',
  });
  Object.assign(d.metadata!, {
    taxPoint: payer.effectiveFrom,
    receivedDate: '2027-01-16',
    claimPeriod: '2027-01',
    deduction: 'full',
    deductibleTax: 2100,
    ...meta,
  });
  return d;
}
function registration(meta: Partial<FilingMetadata> = {}) {
  return purchase({
    registrationClaim: 'property',
    registrationDate: payer.effectiveFrom,
    taxPoint: '2026-12-01',
    receivedDate: '2026-12-02',
    ...meta,
  });
}

describe('2027 period selection and first return', () => {
  it('requires explicit approval for quarterly filing only in the year after registration', () => {
    const quarterly = { ...profile, frequency: 'quarterly' as const };
    const check = (effectiveFrom: string, quarterlyApprovalYear?: number) =>
      reviewFiling({
        profile: { ...quarterly, effectiveFrom, quarterlyApprovalYear },
        vatPayer: true, documents: [],
      }, '2027-Q1', 'DPHDP3');
    expect(blockers(check('2026-04-12'))).toContain('quarterly_approval');
    expect(blockers(check('2026-04-12', 2026))).toContain('quarterly_approval');
    expect(blockers(check('2026-04-12', 2027))).toEqual([]);
    expect(blockers(check('2027-01-01', 2027))).toContain('registration_monthly');
    expect(blockers(check('2025-12-31'))).toEqual([]);
  });

  it('accepts 2027 months and quarters within the published range', () => {
    expect(periodBounds('2027-02').to).toBe('2027-02-28');
    expect(periodBounds('2027-Q4').to).toBe('2027-12-31');
    for (const period of [
      '2025-12',
      '2027-Q0',
      '2027-00',
      '2027-13',
      '2028-01',
    ])
      expect(() => periodBounds(period)).toThrow('period');
    const before = january([doc()], 'DPHDP3', '2026-12');
    expect(blockers(before)).toContain('registration_period');
    expect(before.applicable).toBe(false);
    expect(before.rows).toEqual({});
    expect(
      blockers(
        reviewFiling(
          {
            profile: { ...payer, frequency: 'quarterly' },
            vatPayer: true,
            documents: [],
          },
          '2027-Q1',
          'DPHDP3',
        ),
      ),
    ).toContain('registration_monthly');
  });

  it('keeps pre-registration turnover on 50/51 and starts output VAT on the registration day', async () => {
    const earlier = doc({
      id: 'earlier',
      tax: 0,
      total: 10000,
      buckets: [{ rate: 0, base: 10000, tax: 0 }],
      lines: [],
    });
    Object.assign(earlier.metadata!, {
      taxPoint: '2027-01-14',
      classification: 'nonpayer_domestic',
    });
    const sale = doc();
    sale.metadata!.taxPoint = '2027-01-15';
    const documents = [earlier, sale, doc({ id: 'old', metadata: null })];
    const r = january(documents);
    expect(r.partialPeriod).toEqual({ from: '2027-01-15', to: '2027-01-31' });
    expect(r.rows[1].documents).toEqual([sale.id]);
    expect(r.rows[50]).toEqual({ base: 10000, tax: 0, documents: ['earlier'] });
    expect(r.rows[51]).toEqual(r.rows[50]);
    expect(r.rows[64].tax).toBe(2100);
    const xml = await checkedXml(r);
    expect(xml).toContain('verzePis="03.01.04"');
    expect(xml).toContain('zdobd_od="15.01.2027" zdobd_do="31.01.2027"');
    expect(xml).toContain('<Veta5 plnosv_kf="10000" plnosv_nkf="10000"');
    const kh = january(documents, 'DPHKH1');
    expect(kh.partialPeriod).toBeUndefined();
    expect(kh.statement).toHaveLength(1);
    const khXml = await checkedXml(kh);
    expect(khXml).toContain('verzePis="03.01.17"');
    expect(khXml).toContain('zdph_44="N"');
    expect(khXml).not.toContain('zdobd_');
    const feb = january(documents, 'DPHDP3', '2027-02');
    expect(feb.rows[50]).toBeUndefined();
    expect(await checkedXml(feb)).not.toContain('zdobd_');
  });

  it('does not silently drop unreviewed domestic turnover from earlier months', () => {
    const d = doc({ deliveryDate: '2027-01-01', metadata: null });
    const result = reviewFiling(
      {
        profile: { ...payer, effectiveFrom: '2027-03-01' },
        vatPayer: true,
        documents: [d],
      },
      '2027-03',
      'DPHDP3',
    );
    expect(blockers(result)).toContain('review_document');
  });

  it('blocks an advance received before registration for a later supply in the same year', () => {
    const d = doc({ paidAt: '2027-01-03' });
    d.metadata!.taxPoint = '2027-02-01';
    const result = january([d]);
    expect(blockers(result)).toContain('advance_payment');
    expect(result.rows[1]).toBeUndefined();
  });

  it('requires review after a source date moves from before to after registration', () => {
    const d = purchase({
      taxPoint: '2026-12-01',
      reviewedFingerprint: 'stale',
      claimPeriod: '',
      deduction: 'none',
    });
    d.deliveryDate = '2027-01-16';
    expect(blockers(january([d]))).toContain('review_document');
  });

  it('never classifies earlier purchases as ordinary deductions', () => {
    const d = purchase({ taxPoint: '2027-01-14' });
    expect(blockers(january([d]))).toContain('tax_point');
    d.metadata = null;
    const r = january([d]);
    expect(r.issues).toContainEqual(
      expect.objectContaining({
        code: 'registration_candidate',
        severity: 'warning',
      }),
    );
    expect(r.rows[63].tax).toBe(0);
    expect(blockers(r)).toEqual([]);
  });

  it('validates the 2027 service statement with its whole month header', async () => {
    const sale = doc({
      tax: 0,
      total: 10000,
      buckets: [{ rate: 0, base: 10000, tax: 0 }],
    });
    Object.assign(sale.metadata!, {
      taxPoint: '2027-01-31',
      classification: 'eu_service',
      country: 'DE',
      vatId: 'DE123456789',
    });
    sale.lines[0].treatment = 'eu_service';
    const xml = await checkedXml(january([sale], 'DPHSHV'));
    expect(xml).toContain('verzePis="02.01.05"');
    expect(xml).not.toContain('zdobd_');
  });
});

describe('§79 and fixed assets', () => {
  it('deducts four remaining fifths for a December car only on row 45, without KH', async () => {
    const d = registration({
      assetKind: 'car',
      assetUseDate: '2026-12-15',
      deductibleTax: 1680,
    });
    const r = january([d]);
    expect(r.rows[40]).toBeUndefined();
    expect(r.rows[45].tax).toBe(1680);
    expect(r.rows[47]).toMatchObject({ base: 10000, tax: 2100 });
    for (const n of [46, 63, 65]) expect(r.rows[n].tax).toBe(1680);
    expect(january([d], 'DPHKH1').applicable).toBe(false);
    const xml = await checkedXml(r);
    expect(xml).toContain('odp_rez_nar="1680"');
    expect(xml).toContain('nar_maj="10000" od_maj="2100"');
    const later = january([d], 'DPHDP3', '2027-02');
    expect(later.rows[45]).toBeUndefined();
    expect(later.rows[47]).toBeUndefined();
  });

  it('reports a wholly business car on the registration day on 40, 47 and B2 only', async () => {
    const d = purchase({ assetKind: 'car', assetUseDate: payer.effectiveFrom });
    const sale = doc({ id: 'sale' });
    sale.metadata!.taxPoint = payer.effectiveFrom;
    const r = january([d, sale]);
    expect(r.rows[45]).toBeUndefined();
    expect(r.rows[40]).toEqual(r.rows[47]);
    expect(r.rows[62].documents).toEqual([sale.id]);
    expect(r.rows[63]).toMatchObject({ tax: 2100, documents: [d.id] });
    expect(r.rows[64].tax).toBe(0);
    expect(r.rows[65].tax).toBe(0);
    const kh = january([d], 'DPHKH1');
    expect(kh.statement).toHaveLength(1);
    expect(kh.statement[0].section).toBe('B2');
    expect(await checkedXml(kh)).toContain('pomer="N"');
  });

  it('applies business use before remaining tenths, and handles stock separately', () => {
    const d = registration({
      assetKind: 'immovable',
      assetUseDate: '2026-12-31',
      businessPercent: 60,
      deduction: 'partial',
      deductibleTax: 1134,
    });
    const stock = registration({ taxPoint: '2026-01-15' });
    stock.id = 'stock';
    const r = january([d, stock]);
    expect(blockers(r)).toEqual([]);
    expect(r.rows[45].tax).toBe(3234);
    expect(r.rows[47]).toEqual({ base: 6000, tax: 1260, documents: [d.id] });
  });

  it('reports an asset only once in the period put into use, even when claimed later', async () => {
    const d = purchase({
      assetKind: 'movable',
      assetUseDate: '2027-02-02',
      claimPeriod: '2027-03',
    });
    expect(january([d]).rows[47]).toBeUndefined();
    const feb = january([d], 'DPHDP3', '2027-02');
    expect(feb.rows[47].tax).toBe(2100);
    expect(feb.rows[63].tax).toBe(0);
    expect(await checkedXml(feb)).toContain('od_maj="2100"');
    const mar = january([d], 'DPHDP3', '2027-03');
    expect(mar.rows[47]).toBeUndefined();
    expect(mar.rows[40].tax).toBe(2100);
  });

  it('supports qualifying investment inputs up to 60 months and defers row 47 until use', () => {
    const d = registration({
      registrationClaim: 'investment',
      taxPoint: '2022-01-15',
      assetKind: 'movable',
      assetUseDate: '2027-02-28',
    });
    const r = january([d]);
    expect(blockers(r)).toEqual([]);
    expect(r.rows[45].tax).toBe(2100);
    expect(r.rows[47]).toBeUndefined();
    expect(january([d], 'DPHDP3', '2027-02').rows[47].tax).toBe(2100);
    d.metadata!.taxPoint = '2022-01-14';
    expect(blockers(january([d]))).toContain('registration_claim');
    d.metadata!.taxPoint = '2022-05-01';
    d.metadata!.assetUseDate = '2026-01-14';
    expect(blockers(january([d]))).toContain('registration_claim');
  });

  it.each([
    { taxPoint: '2026-01-14' },
    { taxPoint: '2027-01-15' },
    { registrationDate: '2027-01-14' },
    { claimPeriod: '2027-02' },
    { classification: 'eu_service' },
    { registrationClaim: 'investment' },
    { deduction: 'none' },
    { assetKind: 'car' },
    { receivedDate: '2027-02-01' },
    { assetKind: 'car', assetUseDate: '2026-11-30' },
    { reviewedFingerprint: 'stale' },
  ] as Partial<FilingMetadata>[])(
    'blocks incomplete or ineligible §79 data %j',
    (meta) => {
      const r = january([registration(meta)]);
      expect(blockers(r).length).toBeGreaterThan(0);
      expect(() => generateFilingXml(r, payer, '2027-02-01')).toThrow(
        'blocked',
      );
    },
  );

  it('flags the legacy vehicle cap by date put into use', () => {
    const car = registration({
      assetKind: 'car',
      assetUseDate: '2026-12-31',
      deductibleTax: 352800,
    });
    Object.assign(car, {
      base: 2100000,
      tax: 441000,
      total: 2541000,
      buckets: [{ rate: 21, base: 2100000, tax: 441000 }],
    });
    expect(blockers(january([car]))).toContain('vehicle_limit');
    Object.assign(car.metadata!, {
      assetUseDate: '2027-01-10',
      deductibleTax: 441000,
    });
    expect(blockers(january([car]))).toEqual([]);
  });
});

describe('§75 business use and cross-year rules', () => {
  it('uses gross value for B2, halves supplier amounts by rate and reconciles KH', async () => {
    const d = purchase({
      deduction: 'partial',
      businessPercent: 50,
      deductibleTax: 825.01,
    });
    Object.assign(d, {
      tax: 1650.01,
      total: 11650.01,
      buckets: [
        { rate: 21, base: 5000, tax: 1050.01 },
        { rate: 12, base: 5000, tax: 600 },
      ],
    });
    const r = january([d], 'DPHKH1');
    expect(r.rows[40]).toMatchObject({ base: 2500, tax: 525 });
    expect(r.rows[41]).toMatchObject({ base: 2500, tax: 300 });
    expect(r.statement[0]).toMatchObject({
      section: 'B2',
      attributes: {
        pomer: 'A',
        zakl_dane1: 2500,
        dan1: 525.01,
        zakl_dane2: 2500,
        dan2: 300,
      },
    });
    expect(r.reconciliation.every((c) => c.passed)).toBe(true);
    expect(await checkedXml(r)).toContain('pomer="A"');
  });
  it('converts EUR before taking the business share, without adding a flag to B3', async () => {
    const d = purchase({
      deduction: 'partial',
      businessPercent: 25,
      deductibleTax: 131.25,
      exchangeRate: 25,
      exchangeRateDate: payer.effectiveFrom,
    });
    Object.assign(d, {
      currency: 'EUR',
      base: 100,
      tax: 21,
      total: 121,
      buckets: [{ rate: 21, base: 100, tax: 21 }],
    });
    const r = january([d], 'DPHKH1');
    expect(r.statement[0]).toMatchObject({
      section: 'B3',
      attributes: { zakl_dane1: 625, dan1: 131.25 },
    });
    expect(await checkedXml(r)).not.toContain('pomer=');
  });
  it('keeps reverse-charge liability and B1 at full value', () => {
    const d = purchase({
      classification: 'domestic_reverse_charge',
      reverseChargeCode: '4',
      deduction: 'partial',
      businessPercent: 30,
      deductibleTax: 630,
    });
    Object.assign(d, {
      tax: 0,
      total: 10000,
      buckets: [{ rate: 21, base: 10000, tax: 0 }],
    });
    const r = january([d]);
    expect(blockers(r)).toEqual([]);
    expect(r.statement[0].attributes.dan1).toBe(2100);
    expect(r.rows[43].tax).toBe(630);
    expect(r.rows[64].tax).toBe(1470);
  });
  it.each([undefined, 0, -1, 100, 25.5, NaN])(
    'blocks an invalid business percentage %s',
    (businessPercent) => {
      expect(
        blockers(
          january([purchase({ deduction: 'partial', businessPercent })]),
        ),
      ).toContain('deduction_decision');
    },
  );
  it('reminds the payer to verify actual use at year end without re-claiming input VAT', () => {
    const d = purchase({
      deduction: 'partial',
      businessPercent: 50,
      deductibleTax: 1050,
    });
    const r = january([d], 'DPHDP3', '2027-12');
    expect(r.issues).toContainEqual({
      code: 'proportion_review',
      severity: 'warning',
      documentId: d.id,
      direction: 'received',
    });
    expect(r.rows[63].tax).toBe(0);
  });

  it('checks both the saved amount and the year of first eligibility', () => {
    expect(
      blockers(
        january([purchase({ deduction: 'partial', businessPercent: 50 })]),
      ),
    ).toContain('deductible_amount');
    const d = purchase({
      taxPoint: '2026-12-31',
      receivedDate: '2026-12-31',
      deduction: 'partial',
      businessPercent: 50,
      deductibleTax: 1050,
    });
    const current = () =>
      reviewFiling(
        { profile, vatPayer: true, documents: [d] },
        '2027-01',
        'DPHDP3',
      );
    expect(blockers(current())).toContain('claim_period');
    d.metadata!.receivedDate = '2027-01-01';
    expect(blockers(current())).toEqual([]);
    Object.assign(d.metadata!, {
      deduction: 'full',
      businessPercent: undefined,
      deductibleTax: 2100,
    });
    expect(current().rows[40].tax).toBe(2100);
    expect(blockers(current())).toEqual([]);
  });
  it('uses the supply date for the switch to a three-month §74b deadline', () => {
    const d = purchase({
      deduction: 'partial',
      businessPercent: 50,
      deductibleTax: 1050,
    });
    d.status = 'unpaid';
    const check = (period: string) =>
      blockers(
        reviewFiling(
          { profile, vatPayer: true, documents: [d] },
          period,
          'DPHDP3',
        ),
      );
    expect(check('2027-03')).toEqual([]);
    expect(check('2027-04')).toContain('unpaid_adjustment');
    d.metadata!.taxPoint = '2026-12-31';
    expect(check('2027-04')).toEqual([]);
    expect(check('2027-07')).toContain('unpaid_adjustment');
  });
});
