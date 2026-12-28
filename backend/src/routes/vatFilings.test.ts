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

it('accepts only a following-year approval matching the payer registration', async () => {
  const values = { ...profile, frequency: 'quarterly', quarterlyApprovalYear: 2027 };
  for (const change of [
    { quarterlyApprovalYear: 2026 }, { quarterlyApprovalYear: '2027' },
    { frequency: 'monthly' }, { status: 'identified' }, { effectiveFrom: '' },
  ]) {
    await request(app).put('/vat-filings/profile').send({ ...values, ...change }).expect(400);
  }
  expect(mocks.query).not.toHaveBeenCalled();
  await request(app).put('/vat-filings/profile').send(values).expect(200);
  const [sql, params] = mocks.query.mock.calls[0];
  expect(sql).toContain('WHERE id = $3');
  expect(params.slice(1)).toEqual([true, user]);
  expect(JSON.parse(params[0]).quarterlyApprovalYear).toBe(2027);
});

it('returns owner-scoped profile suggestions without treating them as confirmed metadata', async () => {
  mocks.load.mockResolvedValue({ ...snapshot, profile: null });
  mocks.dbQuery.mockImplementation(async (sql: string, values: unknown[]) => ({
    rows: sql.startsWith('SELECT name')
      ? [
          {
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
