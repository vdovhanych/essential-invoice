import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { doc } from '../test/fixtures/vatFiling';
import { fingerprint } from '../services/vatFilingData';
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  dbQuery: vi.fn(),
  release: vi.fn(),
  load: vi.fn(),
}));
vi.mock('../db/init', () => ({
  query: mocks.query,
  pool: {
    connect: async () => ({ query: mocks.dbQuery, release: mocks.release }),
  },
}));
vi.mock('../services/vatFilingData', async (original) => ({
  ...(await original<typeof import('../services/vatFilingData')>()),
  loadFilingSnapshot: mocks.load,
}));
import { vatFilingRouter } from './vatFilings';
const user = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const id = '00000000-0000-4000-8000-000000000003';
const profile = {
  status: 'payer',
  personType: 'individual',
  frequency: 'monthly',
  vatId: 'CZ9001010007',
  firstName: 'Test',
  lastName: 'Novák',
  street: 'Testovací',
  houseNumber: '1',
  city: 'Praha',
  postcode: '11000',
  taxOffice: '451',
  taxOfficeBranch: '2001',
  activityCode: '621000',
  email: 'vat-test@example.com',
  effectiveFrom: '2026-01-01',
};
const snapshot = { profile, vatPayer: true, documents: [] };
const app = express();
app.use(express.json());
app.use((req, _, next) => {
  (req as any).userId = req.headers['x-test-user'] || user;
  next();
});
app.use('/vat-filings', vatFilingRouter);
beforeEach(() => {
  vi.resetAllMocks();
  mocks.load.mockResolvedValue(structuredClone(snapshot));
  mocks.dbQuery.mockResolvedValue({ rows: [] });
});
describe('VAT dashboard', () => {
  it('uses the owner’s return rows, excludes unresolved costs and drafts and exposes no source data', async () => {
    const cost = doc({ id: 'expense', direction: 'received', lines: [], base: 100, tax: 21, total: 121,
      buckets: [{ rate: 21, base: 100, tax: 21 }] });
    Object.assign(cost.metadata!, { deduction: 'full', deductibleTax: 21, claimPeriod: '2026-08' });
    const invalid = structuredClone(cost);
    invalid.id = 'bad';
    invalid.metadata!.deductibleTax = 1;
    mocks.load.mockResolvedValueOnce({ ...snapshot, documents: [
      doc(), cost, invalid, doc({ id: 'missing', metadata: null }),
      doc({ id: 'draft', status: 'draft' }),
    ] });
    const r = await request(app).get('/vat-filings/summary?period=2026-08').set('x-test-user', other).expect(200);
    expect(mocks.load).toHaveBeenCalledWith(expect.anything(), other);
    expect(r.headers['cache-control']).toContain('no-store');
    expect(r.body).toEqual({ period: '2026-08', from: '2026-08-01', to: '2026-08-31',
      outputVat: 2100, deduction: 21, payable: 2079, excess: 0,
      excludedDocuments: 2, drafts: 1, hasFilingBlockers: false });
  });

  it('counts delayed deductions once and distinguishes a refund from tax due', async () => {
    const cost = doc({ direction: 'received', lines: [], status: 'unpaid' });
    Object.assign(cost.metadata!, { deduction: 'partial', businessPercent: 50, deductibleTax: 1050, claimPeriod: '2026-09' });
    mocks.load.mockResolvedValue({ ...snapshot, profile: { ...profile, effectiveFrom: '2026-08-01' }, documents: [cost] });
    const august = await request(app).get('/vat-filings/summary?period=2026-08').expect(200);
    expect(august.body.deduction).toBe(0);
    const september = await request(app).get('/vat-filings/summary?period=2026-09').expect(200);
    expect(september.body).toMatchObject({ deduction: 1050, excess: 1050, payable: 0 });
  });

  it('honors partial periods and quarterly frequency and rejects invalid periods or missing setup', async () => {
    mocks.load.mockResolvedValueOnce({ ...snapshot, profile: { ...profile, effectiveFrom: '2027-01-15' } });
    expect((await request(app).get('/vat-filings/summary?period=2027-01').expect(200)).body.from).toBe('2027-01-15');
    for (const p of ['2025-02', '2027-13', '2026-Q3', '']) {
      await request(app).get('/vat-filings/summary?period=' + p).expect(400);
    }
    mocks.load.mockResolvedValueOnce({ ...snapshot, profile: null });
    await request(app).get('/vat-filings/summary?period=2026-07').expect(409);
    mocks.load.mockResolvedValueOnce({ ...snapshot, profile: { ...profile, frequency: 'quarterly', effectiveFrom: '2024-01-01' } });
    expect((await request(app).get('/vat-filings/summary?period=2026-Q3').expect(200)).body)
      .toMatchObject({ from: '2026-07-01', to: '2026-09-30', outputVat: 0, deduction: 0 });
  });
});

describe('VAT filing history', () => {
  const versions = '/vat-filings/versions/';
  const params = { period: '2026-08', type: 'DPHDP3' };
  const submit = (submittedOn: string) => request(app).post(versions + id + '/mark-submitted').send({ submittedOn });

  it('only compares with submissions of the same owner, form and period, including archived ones', async () => {
    const before = await request(app).post('/vat-filings/review').send(params).expect(200);
    expect(before.body).toMatchObject({ previousId: null, previousSubmittedOn: null, changed: null, changes: null });
    const [sql, values] = mocks.dbQuery.mock.calls.find(([sql]) => sql.includes('FROM vat_filing_versions'))!;
    expect(values).toEqual([user, params.period, params.type]);
    expect(sql).toContain('user_id = $1 AND period = $2 AND filing_type = $3 AND submitted_on IS NOT NULL');
    expect(sql).toContain('ORDER BY submitted_on DESC, submission_recorded_at DESC, id DESC');
    expect(sql).not.toContain('archived_at IS NULL');
  });

  it('reports changed and removed documents and ignores an unrelated later period', async () => {
    const removed = doc({ id: 'gone', number: 'INV-2' });
    const previous = { id, submitted_on: '2026-09-10', profile, vat_payer: true, documents: [doc(), removed] };
    mocks.dbQuery.mockImplementation(async (sql: string) => ({
      rows: sql.includes('FROM vat_filing_versions') ? [previous] : [],
    }));
    mocks.load.mockResolvedValue({ ...snapshot, documents: [doc({ clientName: 'Updated' })] });
    const result = await request(app).post('/vat-filings/review').send(params).expect(200);
    expect(result.body).toMatchObject({
      previousId: id, previousSubmittedOn: '2026-09-10', changed: true,
      changes: { profile: false, documents: ['gone', 'i1'], removed: [{ id: 'gone', number: 'INV-2' }] },
    });
    const later = doc({ id: 'later', issueDate: '2026-11-01', deliveryDate: '2026-11-01', metadata: null });
    mocks.load.mockResolvedValue({ ...snapshot, documents: [...previous.documents, later] });
    const same = await request(app).post('/vat-filings/review').send(params).expect(200);
    expect(same.body).toMatchObject({ changed: false, changes: { profile: false, documents: [] } });
    expect(same.body.snapshotHash).not.toBe(result.body.snapshotHash);
  });

  it('rejects invalid and future submission dates and requires explicit delete confirmation', async () => {
    for (const date of ['', '2025-02-29', '2099-12-31', '2026-01-01T10:00:00Z'])
      await submit(date).expect(400);
    await request(app).delete(versions + id).expect(400);
    await request(app).delete(versions + id).send({ confirm: 'true' }).expect(400);
    await request(app).post(versions + 'invalid/archive').expect(404);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('only marks active drafts, records a date once and rejects dates before creation', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id, status: 'submitted', submitted_on: '2025-01-15' }] });
    const response = await submit('2025-01-15').expect(200);
    expect(response.body.status).toBe('submitted');
    expect(mocks.query.mock.calls[0][1]).toEqual([id, user, '2025-01-15']);
    expect(mocks.query.mock.calls[0][0]).toContain('AND submitted_on IS NULL AND archived_at IS NULL');
    mocks.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ created_on: '2025-01-15' }] });
    expect((await submit('2025-01-14').expect(400)).body.error).toBe('submission_date');
  });

  it.each(['archive', 'restore', 'mark-submitted', 'delete'])('scopes %s to the owner and detects stale state', async op => {
    const attempt = () => op === 'delete'
      ? request(app).delete(versions + id).send({ confirm: true })
      : request(app).post(versions + id + '/' + op).send({ submittedOn: '2025-02-01' });
    mocks.query.mockResolvedValue({ rows: [] });
    await attempt().set('x-test-user', other).expect(404);
    for (const [sql, values] of mocks.query.mock.calls) {
      expect(sql).toContain('WHERE id = $1 AND user_id = $2');
      expect(values.slice(0, 2)).toEqual([id, other]);
    }
    mocks.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ created_on: '2025-01-01' }] });
    expect((await attempt().expect(409)).body.error).toBe('version_state');
  });

  it('permanently deletes only a confirmed active draft', async () => {
    mocks.query.mockResolvedValue({ rows: [{ id }] });
    await request(app).delete(versions + id).send({ confirm: true }).expect(204);
    expect(mocks.query).toHaveBeenCalledWith(
      expect.stringContaining('WHERE id = $1 AND user_id = $2 AND submitted_on IS NULL AND archived_at IS NULL RETURNING id'),
      [id, user],
    );
  });
});

describe('user-scoped immutable VAT exports', () => {
  it('stores the exact validated XML and a consistent snapshot in one transaction', async () => {
    const draft = {
      id, created_at: '2026-09-08', status: 'draft', submitted_on: null, archived_at: null,
      period: '2026-08', filing_type: 'DPHDP3', filing_mode: 'original', schema_version: '03.01.04',
    };
    mocks.dbQuery.mockImplementation(async (sql: string) => ({
      rows: sql.startsWith('INSERT') ? [draft] : [],
    }));
    const r = await request(app)
      .post('/vat-filings/versions')
      .send({
        period: '2026-08',
        type: 'DPHDP3',
        snapshotHash: fingerprint(snapshot),
      });
    expect(r.status).toBe(201);
    expect(r.body).toEqual(draft);
    expect(mocks.dbQuery.mock.calls[0][0]).toBe(
      'BEGIN ISOLATION LEVEL REPEATABLE READ',
    );
    const [sql, values] = mocks.dbQuery.mock.calls.find((c) =>
      c[0].startsWith('INSERT'),
    )!;
    expect(sql).toContain('snapshot_hash');
    expect(values[0]).toBe(user);
    expect(JSON.parse(values[5])).toEqual(snapshot);
    expect(values[9]).toContain('<DPHDP3');
    expect(JSON.parse(values[8]).epoImportVerified).toBe(false);
    expect(mocks.dbQuery.mock.calls.at(-1)![0]).toBe('COMMIT');
    expect(mocks.release).toHaveBeenCalled();
  });
  it('returns original bytes after settings change, with no regeneration', async () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>\n<Pisemnost>Žluťoučký</Pisemnost>\n';
    mocks.query.mockResolvedValue({
      rows: [{ xml, period: '2026-08', filing_type: 'DPHDP3' }],
    });
    const r = await request(app).get(`/vat-filings/versions/${id}/xml`);
    expect(r.status).toBe(200);
    expect(r.text).toBe(xml);
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledWith(
      expect.stringContaining('AND user_id = $2'),
      [id, user],
    );
  });
  it('returns 404 for another user’s XML and snapshot', async () => {
    mocks.query.mockImplementation(async (_sql: string, params: string[]) => ({
      rows: params[1] === user ? [{ xml: 'original' }] : [],
    }));
    for (const suffix of ['', '/xml']) {
      const r = await request(app)
        .get(`/vat-filings/versions/${id}${suffix}`)
        .set('x-test-user', other);
      expect(r.status).toBe(404);
    }
  });
  it('rejects stale review and unsupported filing modes without inserts', async () => {
    const r = await request(app)
      .post('/vat-filings/versions')
      .send({ period: '2026-08', type: 'DPHDP3', snapshotHash: 'old' });
    expect(r.status).toBe(409);
    expect(
      mocks.dbQuery.mock.calls.some((c) => c[0].startsWith('INSERT')),
    ).toBe(false);
    expect(
      (
        await request(app)
          .post('/vat-filings/versions')
          .send({
            period: '2026-08',
            type: 'DPHDP3',
            mode: 'supplementary',
            snapshotHash: fingerprint(snapshot),
          })
      ).status,
    ).toBe(400);
  });
  it('does not generate XML while identity or document blockers exist', async () => {
    const incomplete = { ...snapshot, profile: null };
    mocks.load.mockResolvedValue(incomplete);
    const r = await request(app)
      .post('/vat-filings/versions')
      .send({
        period: '2026-08',
        type: 'DPHDP3',
        snapshotHash: fingerprint(incomplete),
      });
    expect(r.status).toBe(422);
    expect(
      mocks.dbQuery.mock.calls.some((c) => c[0].startsWith('INSERT')),
    ).toBe(false);
  });
  it('rolls back and returns a generic error without leaking filing data', async () => {
    mocks.load.mockRejectedValue(new Error('sensitive VAT-ID'));
    const r = await request(app)
      .post('/vat-filings/review')
      .send({ period: '2026-08', type: 'DPHDP3' });
    expect(r.status).toBe(500);
    expect(r.text).not.toContain('sensitive');
    expect(mocks.dbQuery).toHaveBeenCalledWith('ROLLBACK');
    expect(mocks.release).toHaveBeenCalled();
  });
  it('scope-checks document review edits before writing', async () => {
    const data = {
      classification: 'domestic',
      country: 'CZ',
      vatId: 'CZ00000027',
      counterpartyType: 'business',
      documentKind: 'ordinary',
      taxPoint: '2026-08-01',
      receivedDate: '2026-08-02',
      reference: '',
      deduction: 'none',
      deductibleTax: 0,
      claimPeriod: '',
      reverseChargeCode: '',
      exchangeRate: 1,
      exchangeRateDate: '2026-08-01',
      exchangeRateSource: 'recorded',
      fingerprint: 'x',
    };
    const r = await request(app)
      .put(`/vat-filings/documents/received/${id}`)
      .set('x-test-user', other)
      .send(data);
    expect(r.status).toBe(404);
    expect(mocks.dbQuery).toHaveBeenCalledWith(
      expect.stringContaining('AND user_id = $2 FOR UPDATE'),
      [id, other],
    );
    expect(
      mocks.dbQuery.mock.calls.some((c) => c[0].startsWith('UPDATE')),
    ).toBe(false);
  });
});

it.each([
  ['payer', '2026-01-01', false],
  ['payer', '2025-08-01', false],
  ['payer', '2026-07-14', true],
  ['payer', '2027-01-01', true],
  ['identified', '2025-08-01', true],
  ['nonpayer', '', true],
] as const)('updates VAT and flat tax tracking together for %s from %s', async (status, effectiveFrom, enabled) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-08-01T10:00:00Z'));
    mocks.dbQuery.mockResolvedValueOnce({}).mockResolvedValueOnce({
      rows: [{ vat_payer: false, pausalni_dan_enabled: true }],
    });
    await request(app).put('/vat-filings/profile').send({ ...profile, status, effectiveFrom }).expect(200);
    const [, params] = mocks.dbQuery.mock.calls.find(([sql]) => sql.includes('UPDATE users'))!;
    expect(params.slice(1)).toEqual([status === 'payer', enabled, user]);
    expect(mocks.dbQuery).toHaveBeenLastCalledWith('COMMIT');
  } finally {
    vi.useRealTimers();
  }
});

it('does not resurrect expired tracking when a VAT profile is changed back to nonpayer', async () => {
  mocks.dbQuery.mockResolvedValueOnce({}).mockResolvedValueOnce({ rows: [{
    vat_payer: true, vat_filing_status: 'payer', vat_effective_from: '2024-06-01', pausalni_dan_enabled: true,
  }] });
  await request(app).put('/vat-filings/profile').send({ ...profile, status: 'nonpayer', effectiveFrom: '' }).expect(200);
  const [, params] = mocks.dbQuery.mock.calls.find(([sql]) => sql.includes('UPDATE users'))!;
  expect(params.slice(1)).toEqual([false, false, user]);
});

it('accepts only a following-year approval matching the payer registration', async () => {
  const values = { ...profile, frequency: 'quarterly', quarterlyApprovalYear: 2027 };
  for (const change of [
    { quarterlyApprovalYear: 2026 }, { quarterlyApprovalYear: '2027' },
    { frequency: 'monthly' }, { status: 'identified' }, { effectiveFrom: '' },
  ]) {
    await request(app).put('/vat-filings/profile').send({ ...values, ...change }).expect(400);
  }
  expect(mocks.dbQuery).not.toHaveBeenCalled();
  mocks.dbQuery.mockResolvedValueOnce({}).mockResolvedValueOnce({ rows: [{ vat_payer: false }] });
  await request(app).put('/vat-filings/profile').send(values).expect(200);
  const [sql, params] = mocks.dbQuery.mock.calls.find(([sql]) => sql.includes('UPDATE users'))!;
  expect(sql).toContain('WHERE id = $4');
  expect(params.slice(1)).toEqual([true, false, user]);
  expect(JSON.parse(params[0]).quarterlyApprovalYear).toBe(2027);
});

it('returns owner-scoped profile suggestions without treating them as confirmed metadata', async () => {
  mocks.load.mockResolvedValue({ ...snapshot, profile: null, documents: [
    doc({ id, direction: 'received' }), doc({ id, direction: 'issued' }),
  ] });
  mocks.dbQuery.mockImplementation(async (sql: string, values: unknown[]) => ({
    rows: sql.startsWith('SELECT name')
      ? [
          {
            attachments: [id],
            name: 'Jana Nováková',
            email: 'jana@example.com',
            company_dic: 'CZ9001010007',
            company_address: 'Dlouhá 123/4, 110 00 Praha',
            vat_payer: true,
          },
        ]
      : [],
  }));
  const response = await request(app).get('/vat-filings/workspace');
  expect(response.status).toBe(200);
  expect(response.body.profile).toBeNull();
  expect(response.body.documents[0].hasFile).toBe(true);
  expect(response.body.documents[1]).not.toHaveProperty('hasFile');
  expect(response.body.profileDefaults).toMatchObject({
    firstName: 'Jana',
    lastName: 'Nováková',
    status: 'payer',
    houseOrientation: '4',
  });
  expect(mocks.dbQuery).toHaveBeenCalledWith(
    expect.stringContaining('WHERE id = $1'),
    [user],
  );
  expect(mocks.dbQuery.mock.calls.some((c) => c[0].startsWith('UPDATE'))).toBe(
    false,
  );
});
it('calculates a confirmed full deduction from the source VAT and drops the transient request flag', async () => {
  const purchase = doc({ id, direction: 'received' });
  mocks.load.mockResolvedValue({ ...snapshot, documents: [purchase] });
  const result = await request(app).put('/vat-filings/documents/received/' + id).send({
    ...purchase.metadata, fingerprint: purchase.fingerprint, deduction: 'full', claimPeriod: '2026-08',
    calculateDeduction: true, deductibleTax: 9999,
  }).expect(200);
  expect(result.body.deductibleTax).toBe(purchase.tax);
  expect(result.body).not.toHaveProperty('calculateDeduction');
});

it('atomically saves an expense breakdown and its reviewed metadata against the updated source', async () => {
  const { doc } = await import('../test/fixtures/vatFiling');
  const before = doc({ id, direction: 'received' });
  const buckets = [
    { rate: 21, base: 8000, tax: 1680 },
    { rate: 12, base: 2000, tax: 420 },
  ];
  const after = { ...before, buckets, fingerprint: 'new-source' };
  mocks.load
    .mockResolvedValueOnce({ ...snapshot, documents: [before] })
    .mockResolvedValueOnce({ ...snapshot, documents: [after] });
  const response = await request(app)
    .put(`/vat-filings/documents/received/${id}`)
    .send({
      ...before.metadata,
      fingerprint: before.fingerprint,
      buckets,
      deduction: 'full',
      claimPeriod: '2026-08',
      deductibleTax: 2100,
    });
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({
    reviewedFingerprint: 'new-source',
    deduction: 'full',
    claimPeriod: '2026-08',
  });
  const updates = mocks.dbQuery.mock.calls.filter((c) =>
    c[0].startsWith('UPDATE'),
  );
  expect(updates).toHaveLength(2);
  expect(updates[0][1]).toEqual([JSON.stringify(buckets), id, user]);
  expect(JSON.parse(updates[1][1][0])).toMatchObject({
    reviewedFingerprint: 'new-source',
    deduction: 'full',
  });
  expect(mocks.dbQuery.mock.calls.at(-1)![0]).toBe('COMMIT');
});
it('rejects breakdown edits that change historical totals without saving any tax metadata', async () => {
  const { doc } = await import('../test/fixtures/vatFiling');
  const before = doc({ id, direction: 'received' });
  mocks.load.mockResolvedValue({ ...snapshot, documents: [before] });
  const response = await request(app)
    .put(`/vat-filings/documents/received/${id}`)
    .send({
      ...before.metadata,
      fingerprint: before.fingerprint,
      buckets: [{ rate: 21, base: 1, tax: 0 }],
    });
  expect(response.status).toBe(422);
  expect(response.body.error).toBe('breakdown_totals');
  expect(mocks.dbQuery.mock.calls.some((c) => c[0].startsWith('UPDATE'))).toBe(
    false,
  );
});

describe('reviewing registration and proportional purchases', () => {
  const path = `/vat-filings/documents/received/${id}`;
  async function setup() {
    const { doc } = await import('../test/fixtures/vatFiling');
    const d = doc({
      id,
      direction: 'received',
      status: 'paid',
      paidAt: '2026-08-15',
    });
    const data = {
      ...snapshot,
      profile: { ...profile, effectiveFrom: '2027-01-15' },
      documents: [d],
    };
    mocks.load.mockResolvedValue(data);
    return {
      data,
      body: {
        ...d.metadata!,
        fingerprint: d.fingerprint,
        deduction: 'partial',
        businessPercent: 75,
        deductibleTax: 9999,
        claimPeriod: '2027-01',
        registrationClaim: 'property',
        registrationDate: '2027-01-15',
        assetKind: 'car',
        assetUseDate: '2026-08-15',
      },
    };
  }
  it('derives the amount from the locked source and saves it through a validated XML version', async () => {
    const { data, body } = await setup();
    const saved = await request(app).put(path).send(body);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      businessPercent: 75,
      deductibleTax: 1260,
      registrationClaim: 'property',
      assetKind: 'car',
      assetUseDate: '2026-08-15',
      registrationDate: '2027-01-15',
    });
    const update = mocks.dbQuery.mock.calls.find(([sql]) =>
      sql.startsWith('UPDATE expenses'),
    );
    expect(update![1]).toEqual([JSON.stringify(saved.body), id, user]);
    data.documents[0].metadata = saved.body;
    const params = { period: '2027-01', type: 'DPHDP3' };
    const preview = await request(app).post('/vat-filings/review').send(params);
    expect(preview.status).toBe(200);
    expect(preview.body.review.rows[45].tax).toBe(1260);
    expect(preview.body.review.rows[47].tax).toBe(1575);
    mocks.dbQuery.mockImplementation(async (sql: string) => ({
      rows: sql.startsWith('INSERT') ? [{ id }] : [],
    }));
    const version = await request(app)
      .post('/vat-filings/versions')
      .send({
        ...params,
        snapshotHash: preview.body.snapshotHash,
      });
    expect(version.status).toBe(201);
    const values = mocks.dbQuery.mock.calls.find(([sql]) =>
      sql.startsWith('INSERT'),
    )![1];
    expect(values[9]).toContain('odp_rez_nar="1260"');
    expect(values[9]).toContain('od_maj="1575"');
    expect(JSON.parse(values[8]).xsd.valid).toBe(true);
  });
  it.each([
    { businessPercent: 0 },
    { businessPercent: '50' },
    { businessPercent: 100 },
    { businessPercent: 50.5 },
    { assetUseDate: '2026-02-29' },
    { assetKind: 'unknown' },
    { registrationClaim: true },
    { claimPeriod: '2027-02' },
    { classification: 'eu_service' },
    { deduction: 'none' },
    {
      registrationClaim: 'investment',
      assetKind: undefined,
      assetUseDate: undefined,
    },
  ])('rejects invalid metadata without writes %j', async (patch) => {
    const { body } = await setup();
    expect(
      (
        await request(app)
          .put(path)
          .send({ ...body, ...patch })
      ).status,
    ).toBe(400);
    expect(mocks.dbQuery).not.toHaveBeenCalled();
  });
  it('rejects stale registration dates before writing a breakdown or confirming eligibility', async () => {
    const { body } = await setup();
    const result = await request(app)
      .put(path)
      .send({ ...body, registrationDate: '2027-01-10' });
    expect(result.status).toBe(409);
    expect(
      mocks.dbQuery.mock.calls.some(([sql]) => sql.startsWith('UPDATE')),
    ).toBe(false);
  });
});

describe('period overview and reporting details', () => {
  const overview = '/vat-filings/period?period=2026-08';

  it('uses one snapshot for the three forms, scoped history, amounts and check links', async () => {
    const data = { ...snapshot, documents: [doc(), doc({ id: 'later', metadata: null, deliveryDate: '2027-01-10', issueDate: '2027-01-10' })] };
    mocks.load.mockResolvedValue(data);
    const r = await request(app).get(overview).set('x-test-user', other).expect(200);
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith(expect.anything(), other);
    expect(r.headers['cache-control']).toContain('no-store');
    expect(r.body).toMatchObject({
      period: '2026-08', deadline: '2026-09-25', payable: 2100, snapshotHash: fingerprint(data),
      documents: [{ id: 'i1', number: '2026001', direction: 'issued' }], issues: [],
      forms: [
        { type: 'DPHDP3', applicable: true, blocked: false, canReplace: false },
        { type: 'DPHKH1', applicable: true, blocked: false, canReplace: false },
        { type: 'DPHSHV', applicable: false, reason: 'no_activity', blocked: false },
      ],
    });
    expect(r.text).not.toContain(profile.vatId);
    expect(r.text).not.toContain('reviewedFingerprint');
    for (const [sql, args] of mocks.dbQuery.mock.calls.filter(([sql]) => sql.includes('FROM vat_filing_versions'))) {
      expect(sql).toContain(sql.includes('AS payable')
        ? 'WHERE user_id = $1 AND period <= $2' : 'WHERE user_id = $1 AND period = $2');
      expect(args.slice(0, 2)).toEqual([other, '2026-08']);
      if (sql.includes('ORDER BY created_at')) {
        expect(sql).toContain('snapshot_hash = $3 AS matches_snapshot');
        expect(args[2]).toBe(r.body.snapshotHash);
      }
    }
  });

  it('deduplicates document blockers without reporting a false negative, and excludes their amounts', async () => {
    mocks.load.mockResolvedValue({ ...snapshot, documents: [doc({ metadata: null })] });
    const { body } = await request(app).get(overview).expect(200);
    expect(body.issues).toEqual([{ code: 'review_document', documentId: 'i1', direction: 'issued',
      severity: 'blocker', types: ['DPHDP3', 'DPHKH1', 'DPHSHV'] }]);
    expect(body.forms.map((f: any) => f.blocked)).toEqual([true, true, true]);
    expect(body.forms[2].reason).toBe('review_required');
    expect(body.excludedDocuments).toBe(1);
    expect(body.outputVat).toBe(0);
  });

  it('keeps form-specific errors on KH and does not request KH email for inactive periods', async () => {
    const data = { ...snapshot, profile: { ...profile, email: '' } };
    mocks.load.mockResolvedValueOnce(data).mockResolvedValueOnce({ ...data, documents: [doc()] });
    const empty = await request(app).get(overview).expect(200);
    expect(empty.body.issues).toEqual([]);
    expect(empty.body.forms[1]).toMatchObject({ blocked: false, applicable: false, reason: 'no_activity' });
    const active = await request(app).get(overview).expect(200);
    expect(active.body.issues).toEqual([{ types: ['DPHKH1'], severity: 'blocker', code: 'identity', field: 'email' }]);
    expect(active.body.forms[0].blocked).toBe(false);
  });

  it('calculates SH independently for an identified service supplier and blocks replacement of SH', async () => {
    const sale = doc({ tax: 0, total: 10000, buckets: [{ rate: 0, base: 10000, tax: 0 }],
      lines: [{ rate: 0, base: 10000, tax: 0, treatment: 'eu_service', code: '' }] });
    Object.assign(sale.metadata!, { classification: 'eu_service', country: 'DE', vatId: 'DE123456789' });
    const identified = { ...profile, status: 'identified' };
    mocks.load.mockResolvedValue({ profile: identified, vatPayer: false, documents: [sale] });
    mocks.dbQuery.mockImplementation(async (_sql, args) => ({ rows: args?.[2] === 'DPHSHV'
      ? [{ id, submitted_on: '2026-09-01', documents: [sale], profile: identified, vat_payer: false }] : [] }));
    const { body } = await request(app).get(overview).expect(200);
    expect(body.forms).toMatchObject([
      { applicable: false }, { applicable: false, reason: 'identified_no_kh' },
      { applicable: true, blocked: false, previousId: id, canReplace: false, changed: false },
    ]);
  });

  it('rejects invalid and unregistered periods for both the overview and register', async () => {
    for (const route of ['period', 'register.xlsx']) {
      const prefix = '/vat-filings/' + route + '?period=';
      await request(app).get(prefix + '2027-13').expect(400);
      await request(app).get(prefix + '2026-Q2').expect(400);
      mocks.load.mockResolvedValueOnce({ ...snapshot, profile: null });
      await request(app).get(prefix + '2026-08').expect(409);
    }
  });

  it('guards replacement eligibility and uses the latest submitted baseline even when archived', async () => {
    const params = { period: '2027-11', type: 'DPHDP3', snapshotHash: fingerprint(snapshot) };
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2027-12-27T18:00:00Z'));
      await request(app).post('/vat-filings/versions').send({ ...params, mode: 'replacement' }).expect(409);
      mocks.dbQuery.mockImplementation(async (sql, args) => ({
        rows: sql.startsWith('INSERT') ? [{ id: 'new' }] :
          args?.[2] === 'DPHDP3' ? [{ id, submitted_on: '2027-12-03', documents: [doc()], profile, vat_payer: true }] : [],
      }));
      const url = '/vat-filings/period?period=2027-11';
      const { body } = await request(app).get(url).expect(200);
      expect(body.deadline).toBe('2027-12-27');
      expect(body.forms[0]).toMatchObject({ previousId: id, canReplace: true, changed: true });
      await request(app).post('/vat-filings/versions').send(params).expect(409);
      await request(app).post('/vat-filings/versions').send({ ...params, mode: 'replacement', previousId: other }).expect(409);
      await request(app).post('/vat-filings/versions').send({ ...params, mode: 'replacement', previousId: id }).expect(201);
      vi.setSystemTime(new Date('2027-12-27T23:10:00Z'));
      expect((await request(app).get(url)).body.forms[0].canReplace).toBe(false);
      await request(app).post('/vat-filings/versions').send({ ...params, mode: 'replacement' }).expect(422);
    } finally { vi.useRealTimers(); }
  });

  it('limits placement to the requested document, direction and owner', async () => {
    const path = '/vat-filings/documents/issued/' + id + '/placement';
    await request(app).get(path.replace(id, 'bad')).expect(400);
    await request(app).get(path.replace('issued', 'other')).expect(400);
    await request(app).get(path).set('x-test-user', other).expect(404);
    expect(mocks.load).toHaveBeenCalledWith(expect.anything(), other, { direction: 'issued', id });
    mocks.load.mockResolvedValue({ ...snapshot, documents: [doc({ id })] });
    await request(app).get(path.replace('issued', 'received')).expect(404);
    const r = await request(app).get(path).expect(200);
    expect(r.body).toEqual({ status: 'included', placements: [{ period: '2026-08', rows: ['1'], control: ['A4'], eu: [] }] });
  });

  it('downloads the selected register and rejects a stale preview', async () => {
    const url = '/vat-filings/register.xlsx?period=2026-08&snapshotHash=';
    await request(app).get(url + 'stale').expect(409);
    const r = await request(app).get(url + fingerprint(snapshot)).set('x-test-user', other).expect(200);
    expect(mocks.load).toHaveBeenLastCalledWith(expect.anything(), other);
    expect(r.headers['content-disposition']).toContain('DPH-2026-08.xlsx');
    expect(r.headers['content-type']).toContain('spreadsheetml.sheet');
  });
});

it('only suggests inline deductions for unreviewed domestic candidates and protects concurrent decisions', async () => {
  const purchase = doc({ id, direction: 'received', lines: [], metadata: null, status: 'unpaid', receivedDate: '2026-08-03' });
  const data = { ...snapshot, documents: [purchase, { ...purchase, id: 'eur', currency: 'EUR' },
    { ...purchase, id: 'stale', metadata: { ...doc().metadata!, reviewedFingerprint: 'stale' } }] };
  mocks.load.mockResolvedValue(data);
  const { body } = await request(app).get('/vat-filings/period?period=2026-08').expect(200);
  expect(body.documents[0].purchase).toMatchObject({ taxPoint: '2026-08-01', receivedDate: '2026-08-03', tax: 2100, fingerprint: 'source' });
  expect(body.documents[1].purchase).toBeUndefined();
  expect(body.documents[2].purchase).toBeUndefined();
  const values = { ...doc().metadata, deduction: 'full', deductibleTax: 2100, claimPeriod: '2026-08',
    fingerprint: purchase.fingerprint, snapshotHash: body.snapshotHash };
  const path = '/vat-filings/documents/received/' + id;
  mocks.load.mockResolvedValueOnce({ ...data, documents: [{ ...purchase, metadata: doc().metadata }] });
  await request(app).put(path).send(values).expect(409);
  expect(mocks.dbQuery.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false);
  await request(app).put(path).send(values).expect(200);
});

describe('manual VAT payments', () => {
  const overview = '/vat-filings/period?period=2026-08';
  const path = '/vat-filings/payments/2026-08';
  const entry = { versionId: id, amount: 500, paidOn: '2026-09-10' };
  const filed = { id, period: '2026-08', submitted_on: '2026-09-09', payable: '500', paid_on: null, paid_amount: null };
  const paid = { ...filed, paid_on: entry.paidOn, paid_amount: '500' };
  const replacementId = '00000000-0000-4000-8000-000000000004';
  const replacement = { ...filed, id: replacementId, payable: '540', submitted_on: '2026-09-20' };
  const updated = () => mocks.dbQuery.mock.calls.find(([sql]) => sql.startsWith('UPDATE vat_filing_versions'));
  function seed(rows: object[]) {
    mocks.dbQuery.mockImplementation(async (sql: string) => ({
      rows: sql.includes('AS payable') ? rows : sql.startsWith('UPDATE') ? [{ id }] : [],
    }));
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-29T22:15:00Z'));
    return () => vi.useRealTimers();
  });

  it('uses the submitted return, keeps archived payments and reports outstanding earlier periods separately', async () => {
    seed([replacement, paid, { ...filed, period: '2026-07' }, { ...paid, period: '2026-06' }]);
    const { body } = await request(app).get(overview).set('x-test-user', other).expect(200);
    expect(body.payable).toBe(0);
    expect(body.payment).toEqual({ versionId: replacementId, submittedOn: '2026-09-20',
      payable: 540, paid: 500, remaining: 40, entries: [entry] });
    expect(body.outstanding).toEqual([{ period: '2026-07', remaining: 500, deadline: '2026-08-25' }]);
    const [sql, params] = mocks.dbQuery.mock.calls.find(([sql]) => sql.includes('AS payable'))!;
    expect(sql).toContain("calculation #>> '{rows,64,tax}'");
    expect(sql).toContain("filing_type = 'DPHDP3' AND submitted_on IS NOT NULL");
    expect(sql).toContain('ORDER BY period DESC, submitted_on DESC, submission_recorded_at DESC, id DESC');
    expect(sql).not.toContain('archived_at IS NULL');
    expect(params).toEqual([other, '2026-08']);
  });

  it('never requests payment on an unfiled return, a refund, or an incomplete legacy snapshot', async () => {
    for (const rows of [[], [{ ...filed, payable: '0' }], [{ ...filed, payable: null }]]) {
      seed(rows);
      expect((await request(app).get(overview).expect(200)).body.payment).toBeNull();
      await request(app).put(path).send(entry).expect(409);
    }
    expect(updated()).toBeUndefined();
  });

  it('validates amount, period, date in Prague and confirmation before accessing the database', async () => {
    for (const invalid of [{ amount: -1 }, { amount: 0 }, { amount: 0.1 }, { amount: '500' },
      { paidOn: '2026-10-01' }, { paidOn: '2026-02-29' }, { versionId: 'unknown' }]) {
      await request(app).put(path).send({ ...entry, ...invalid }).expect(400);
    }
    await request(app).put('/vat-filings/payments/2026-13').send(entry).expect(400);
    await request(app).delete(path).send(entry).expect(400);
    expect(mocks.dbQuery).not.toHaveBeenCalled();
  });

  it('locks the owner’s submitted returns, accepts the exact balance, and rejects duplicate or stale payments', async () => {
    seed([replacement, paid]);
    await request(app).put(path).send(entry).expect(409);
    await request(app).put(path).send({ ...entry, versionId: replacementId, amount: 540 }).expect(409);
    expect(updated()).toBeUndefined();
    await request(app).put(path).set('x-test-user', other)
      .send({ versionId: replacementId, amount: 40, paidOn: '2026-09-30' }).expect(204);
    const [select, args] = mocks.dbQuery.mock.calls.find(([sql, values]) =>
      sql.includes('FOR UPDATE') && values[0] === other)!;
    expect(select).toContain('user_id = $1 AND period = $2');
    expect(args).toEqual([other, '2026-08']);
    const [sql, values] = updated()!;
    expect(sql).toContain("WHERE id = $1 AND user_id = $2 AND period = $3 AND filing_type = 'DPHDP3'");
    expect(sql).toContain('submitted_on IS NOT NULL AND paid_on IS NULL');
    expect(values).toEqual([replacementId, other, '2026-08', '2026-09-30', 40]);
    seed([{ ...replacement, paid_amount: '40', paid_on: '2026-09-30' }, paid]);
    await request(app).put(path).send({ ...entry, versionId: replacementId, amount: 40 }).expect(409);
    expect((await request(app).get(overview)).body.payment.remaining).toBe(0);
  });

  it('prevents a second payment after a lower replacement and allows undoing only a confirmed matching entry', async () => {
    seed([{ ...replacement, payable: '375' }, paid]);
    expect((await request(app).get(overview)).body.payment).toMatchObject({ paid: 500, payable: 375, remaining: 0 });
    await request(app).put(path).send({ ...entry, versionId: replacementId }).expect(409);
    await request(app).delete(path).send({ ...entry, confirm: true, paidOn: '2026-09-11' }).expect(409);
    expect(updated()).toBeUndefined();
    await request(app).delete(path).send({ ...entry, confirm: true }).expect(204);
    expect(updated()![1]).toEqual([id, user, '2026-08', null, null]);
  });

  it('rolls back a competing payment and requests a fresh review', async () => {
    mocks.dbQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FOR UPDATE')) throw Object.assign(new Error('concurrent update'), { code: '40001' });
      return { rows: [] };
    });
    await request(app).put(path).send(entry).expect(409, { error: 'payment_changed' });
    expect(mocks.dbQuery).toHaveBeenLastCalledWith('ROLLBACK');
    expect(mocks.release).toHaveBeenCalledOnce();
  });
});
