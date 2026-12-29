import { it, expect, vi } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { profile, doc } from '../test/fixtures/vatFiling';
import { filingDeadline, reviewFiling } from './vatFiling';
import { loadFilingSnapshot } from './vatFilingData';
import { documentPlacement } from './vatPlacement';
import { vatRegister } from './vatRegister';

const snapshot = { profile, vatPayer: true, documents: [] };

it('handles quarter ends, holidays and year boundaries', () => {
  expect(filingDeadline('2026-11')).toBe('2026-12-28');
  expect(filingDeadline('2027-Q1')).toBe('2027-04-26');
  expect(filingDeadline('2027-12')).toBe('2028-01-25');
});

it('separates the asset and deduction periods, excluding summary rows and stale reviews', () => {
  const cost = doc({ direction: 'received', lines: [], status: 'paid', paidAt: '2026-08-04' });
  Object.assign(cost.metadata!, { assetKind: 'movable', assetUseDate: '2026-08-03',
    deduction: 'full', deductibleTax: 2100, claimPeriod: '2026-09' });
  expect(documentPlacement(snapshot, cost)).toEqual({ status: 'included', placements: [
    { period: '2026-08', rows: ['47'], control: [], eu: [] },
    { period: '2026-09', rows: ['40'], control: ['B2'], eu: [] },
  ] });
  expect(documentPlacement(snapshot, { ...cost, fingerprint: 'changed' })).toEqual({ status: 'review', placements: [] });
  expect(documentPlacement(snapshot, { ...cost, metadata: { ...cost.metadata!, claimPeriod: 'invalid' } }).status).toBe('review');
  expect(documentPlacement(snapshot, doc({ status: 'draft' })).status).toBe('draft');
  expect(documentPlacement(snapshot, doc({ direction: 'received', lines: [] })).status).toBe('outside');
});

it('does not present a reconciliation-only A2 as a filing for an identified person', () => {
  const purchase = doc({ direction: 'received', lines: [], tax: 0, total: 10000, buckets: [{ rate: 21, base: 10000, tax: 0 }] });
  Object.assign(purchase.metadata!, { classification: 'eu_service', country: 'DE', vatId: 'DE123456789' });
  expect(documentPlacement({ ...snapshot, profile: { ...profile, status: 'identified' }, vatPayer: false }, purchase))
    .toMatchObject({ placements: [{ rows: ['5'], control: [], eu: [] }] });
});

it.each(['issued', 'received'] as const)('reads just the owned %s record for a document preview', async direction => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await loadFilingSnapshot(db, 'user', { direction, id: 'doc' });
  expect(db.query).toHaveBeenCalledTimes(2);
  const [sql, params] = db.query.mock.calls[1];
  expect(params).toEqual(['user', 'doc']);
  expect(sql).toContain(direction === 'issued' ? 'i.user_id = $1 AND i.id = $2' : 'e.user_id = $1 AND e.id = $2');
});

it('writes separate Excel sheets with safe text and actual VAT sections, including unresolved purchases', () => {
  const data = { ...snapshot, documents: [
    doc({ number: '0001', clientName: '=A1<&' }), doc({ direction: 'received', id: 'e1', number: 'N1', metadata: null }),
  ] };
  const sheets = unzipSync(vatRegister(data, reviewFiling(data, '2026-08', 'DPHDP3'), false));
  const invoices = strFromU8(sheets['xl/worksheets/sheet1.xml']);
  expect(invoices).toContain('>0001</t>');
  expect(invoices).toContain('>=A1&lt;&amp;</t>');
  expect(invoices).not.toContain('<f>');
  expect(invoices).toContain('>A4</t>');
  expect(invoices).not.toContain('>N1</t>');
  expect(strFromU8(sheets['xl/worksheets/sheet2.xml'])).toContain('Zkontrolovat doklad');
});
