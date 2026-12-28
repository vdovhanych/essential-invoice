import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';
import bcrypt from 'bcryptjs';
import express from 'express';
import request from 'supertest';
import { unzipSync, strFromU8 } from 'fflate';
import { validateXML } from 'xmllint-wasm';
import type { SeedOptions } from './developmentSeed';

const urlString = process.env.SEED_TEST_DATABASE_URL;
describe.skipIf(!urlString)('development scenarios on PostgreSQL', () => {
  let pool: Pool;
  let seed: typeof import('./developmentSeed').seedDevelopmentData;
  const email = `seed-${randomUUID()}@example.invalid`;
  const retryEmail = `retry-${randomUUID()}@example.invalid`;
  const secondEmail = `other-${randomUUID()}@example.invalid`;
  let options: SeedOptions;
  let retryEmails: string[] = [];
  let emails: string[] = [];
  beforeAll(async () => {
    const url = new URL(urlString!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/essential_seed_test') throw new Error('Use a disposable localhost essential_seed_test database');
    Object.assign(process.env, { DB_HOST: url.hostname, DB_PORT: url.port || '5432', DB_NAME: 'essential_seed_test', DB_USER: decodeURIComponent(url.username), DB_PASSWORD: decodeURIComponent(url.password) });
    const db = await import('./init');
    pool = db.pool;
    await db.initializeDatabase();
    const { seedDevelopmentData, seedEmail, seedScenarios } = await import('./developmentSeed');
    seed = seedDevelopmentData;
    options = { email: email.toUpperCase(), password: 'test-password-only', date: '2026-10-26', scenarios: [...seedScenarios] };
    const scenarioEmails = (base: string) => seedScenarios.map(s => seedEmail(base, s));
    retryEmails = scenarioEmails(retryEmail);
    emails = [...scenarioEmails(email), ...retryEmails, ...scenarioEmails(secondEmail)];
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('External network disabled in seed test'); }));
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (pool) {
      await pool.query('DELETE FROM users WHERE email = ANY($1::text[])', [emails]);
      await pool.end();
    }
  });

  it('creates consistent current fixtures, usable PDFs/ISDOC/ZIP, reviewed VAT history and safe local settings', async () => {
    const users = await seed(pool, options);
    expect(users.map(u => u.scenario)).toEqual(['core', 'vat', 'identified', 'registration', 'car_after', 'car_before']);
    const core = users[0].userId;
    const vat = users[1].userId;
    const identified = users[2].userId;
    const ids = users.map(u => u.userId);
    const { validateIco } = await import('../utils/validation');
    const { loadInvoiceDocument } = await import('../services/invoiceDocument');
    const { generateInvoicePDF } = await import('../services/pdfGenerator');
    const { generateISDOC } = await import('../services/isdocGenerator');
    const { loadFilingSnapshot } = await import('../services/vatFilingData');
    const { reviewFiling } = await import('../services/vatFiling');
    const { validateFilingXml } = await import('../services/vatFilingXml');
    const { generateAccountantExport, validatePeriod } = await import('../services/accountantExport');
    const invoices = (await pool.query('SELECT * FROM invoices WHERE user_id=ANY($1::uuid[])', [ids])).rows;
    expect(invoices).toHaveLength(47);
    expect(invoices.filter(i => i.user_id === core)).toHaveLength(10);
    expect(new Set(invoices.filter(i => i.user_id === core).map(i => i.status))).toEqual(new Set(['paid', 'sent', 'overdue', 'draft', 'cancelled']));
    const ownerRows = (await pool.query('SELECT company_ico,password_hash FROM users WHERE id=ANY($1::uuid[])', [ids])).rows;
    for (const user of ownerRows) {
      expect(validateIco(user.company_ico).valid).toBe(true);
      expect(await bcrypt.compare(options.password, user.password_hash)).toBe(true);
    }
    for (const c of (await pool.query('SELECT ico FROM clients WHERE user_id=ANY($1::uuid[]) AND ico IS NOT NULL', [ids])).rows) expect(validateIco(c.ico).valid).toBe(true);
    for (const i of invoices) {
      const doc = await loadInvoiceDocument(i.id, i.user_id);
      expect(doc.items.reduce((s, l) => s + Math.round(l.total * 100), 0)).toBe(Math.round(Number(i.subtotal) * 100));
      expect(doc.items.reduce((s, l) => s + Math.round(l.vatAmount * 100), 0)).toBe(Math.round(Number(i.vat_amount) * 100));
      expect(Math.round((Number(i.subtotal) + Number(i.vat_amount)) * 100)).toBe(Math.round(Number(i.total) * 100));
      expect(i.currency === 'CZK' ? i.qr_payment_data.includes('*ACC:CZ6508000000192000145399*') : Number(i.total_czk) === Math.round(Number(i.total) * Number(i.exchange_rate) * 100) / 100).toBe(true);
    }
    const find = (key: string, uid = core) => invoices.find(i => i.user_id === uid && i.notes === `Seed: ${key}`)!;
    expect(find('rounding').total).toBe('0.02');
    expect(find('tax-rounding', vat).vat_amount).toBe('0.01');
    expect(find('kh-exact-10000', vat).total).toBe('10000.00');
    expect(find('kh-above-10000', vat).total).toBe('10000.01');
    const missing = (await pool.query(`SELECT count(*) FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id WHERE i.user_id=ANY($1::uuid[]) AND (ii.vat_rate IS NULL OR ii.vat_amount IS NULL)`, [ids])).rows[0];
    expect(missing.count).toBe('0');
    const expenses = (await pool.query('SELECT * FROM expenses WHERE user_id=ANY($1::uuid[])', [ids])).rows;
    expect(expenses).toHaveLength(11);
    for (const e of expenses) {
      expect(e.vat_breakdown.length).toBeGreaterThan(0);
      expect(Math.round(e.vat_breakdown.reduce((s: number, b: any) => s + b.base + b.tax, 0) * 100)).toBe(Math.round(Number(e.total) * 100));
      if (e.currency === 'EUR') expect(Number(e.total_czk)).toBe(Math.round(Number(e.total) * Number(e.exchange_rate) * 100) / 100);
    }
    for (const currency of ['CZK', 'EUR']) {
      const i = invoices.find(i => i.currency === currency && i.user_id === core)!;
      const pdf = await generateInvoicePDF(i.id, core);
      expect(pdf.subarray(0,5).toString()).toBe('%PDF-');
      const { xml } = await generateISDOC(i.id, core);
      const schema = readFileSync(new URL('../test/fixtures/isdoc/isdoc-invoice-6.0.2.xsd', import.meta.url), 'utf8');
      expect((await validateXML({ xml: [{fileName: 'invoice.xml', contents: xml}], schema: [schema] })).valid).toBe(true);
    }
    const files = unzipSync(await generateAccountantExport(core, validatePeriod('2026-01-01', '2026-12-31', 'issue')));
    expect(Object.keys(files).some(f => f.startsWith('received/') && f.endsWith('synthetic-receipt.png'))).toBe(true);
    const csv = strFromU8(files['issued-invoices.csv']);
    expect(csv).not.toContain(find('draft').id);
    expect(csv).not.toContain(find('cancelled').id);
    expect(strFromU8(files['received-expenses.csv'])).toContain('Syntetický dodavatel');
    const vatSnapshot = await loadFilingSnapshot(pool, vat);
    const kh = reviewFiling(vatSnapshot, '2026-08', 'DPHKH1');
    expect(kh.issues.filter(i => i.severity === 'blocker')).toEqual([]);
    expect(kh.statement.find(r => r.documents.includes(find('kh-exact-10000', vat).id))?.section).toBe('A5');
    expect(kh.statement.find(r => r.documents.includes(find('kh-above-10000', vat).id))?.section).toBe('A4');
    const io = await loadFilingSnapshot(pool, identified);
    expect(reviewFiling(io, '2026-08', 'DPHKH1').applicable).toBe(false);
    expect(reviewFiling(io, '2026-08', 'DPHDP3').rows['5'].tax).toBeGreaterThan(0);
    const versions = (await pool.query('SELECT * FROM vat_filing_versions WHERE user_id=ANY($1::uuid[])', [ids])).rows;
    expect(versions).toHaveLength(11);
    for (const version of versions) {
      expect(version.validation.epoImportVerified).toBe(false);
      expect((await validateFilingXml(version.filing_type, version.xml)).valid).toBe(true);
    }
    await expect(pool.query("UPDATE vat_filing_versions SET xml='changed' WHERE id=$1", [versions[0].id])).rejects.toThrow('immutable');
    expect((await pool.query('SELECT count(*) FROM settings WHERE user_id=ANY($1::uuid[]) AND (smtp_host IS NOT NULL OR imap_host IS NOT NULL OR ai_enabled)', [ids])).rows[0].count).toBe('0');
    expect((await pool.query('SELECT count(*) FROM recurring_invoices WHERE user_id=$1 AND (active OR auto_send)', [core])).rows[0].count).toBe('0');

    const { authRouter } = await import('../routes/auth');
    vi.stubEnv('JWT_SECRET', 'synthetic-seed-login-test-only-secret');
    const loginApp = express(); loginApp.use(express.json()); loginApp.use('/auth', authRouter);
    for (const user of users) {
      const response = await request(loginApp).post('/auth/login').send({ email: user.email.toUpperCase(), password: options.password });
      expect(response.status).toBe(200);
      expect(response.body.user.id).toBe(user.userId);
      expect(response.body.token).toEqual(expect.any(String));
    }
    const { paymentRouter } = await import('../routes/payments');
    const { invoiceRouter } = await import('../routes/invoices');
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => { (req as any).userId = core; next(); });
    app.use('/payments', paymentRouter); app.use('/invoices', invoiceRouter);
    for (const key of ['matchable-czk', 'matchable-eur']) {
      const invoice = find(key);
      const p = (await pool.query('SELECT id FROM payments WHERE user_id=$1 AND variable_symbol=$2 AND invoice_id IS NULL', [core, invoice.variable_symbol])).rows[0];
      const candidates = await request(app).get(`/payments/${p.id}/matches`);
      expect(candidates.body.some((c: any) => c.id === invoice.id && c.matchReason === 'variable_symbol')).toBe(true);
      const matched = await request(app).post(`/payments/${p.id}/match`).send({ invoiceId: invoice.id });
      expect(matched.status).toBe(200);
    }
    expect((await request(app).get(`/invoices/${find('mixed-domestic', vat).id}`)).status).toBe(404);
    expect((await request(app).post(`/invoices/${find('draft').id}/mark-sent`)).status).toBe(200);
    expect((await request(app).post(`/invoices/${find('draft').id}/mark-paid`).send({ paidAt: '2026-10-26' })).status).toBe(200);
    expect((await request(app).post(`/invoices/${find('draft').id}/cancel`)).status).toBe(404);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  }, 60000);

  it('refuses existing identities without changes and creates another independent account', async () => {
    const before = (await pool.query('SELECT id FROM users WHERE email=ANY($1::text[]) ORDER BY email', [emails])).rows;
    await expect(seed(pool, options)).rejects.toThrow('already exists');
    expect((await pool.query('SELECT id FROM users WHERE email=ANY($1::text[]) ORDER BY email', [emails])).rows).toEqual(before);
    const [second] = await seed(pool, { ...options, email: secondEmail, scenarios: ['core'] });
    expect((await pool.query('SELECT count(*) FROM invoices WHERE user_id=$1', [second.userId])).rows[0].count).toBe('10');
    expect((await pool.query(`SELECT count(*) FROM invoices i JOIN clients c ON c.id=i.client_id WHERE i.user_id=$1 AND c.user_id<>i.user_id`, [second.userId])).rows[0].count).toBe('0');
  });

  it('adds a standalone first-return login alongside existing accounts and preserves the January baseline', async () => {
    const { loadFilingSnapshot } = await import('../services/vatFilingData');
    const { reviewFiling } = await import('../services/vatFiling');
    const [account] = await seed(pool, { ...options, email: secondEmail, scenarios: ['registration'] });
    expect(account.email).toBe(`registration_${secondEmail}`);
    const snapshot = await loadFilingSnapshot(pool, account.userId);
    expect(snapshot.vatPayer).toBe(true);
    expect(snapshot.profile).toMatchObject({ status: 'payer', frequency: 'monthly', effectiveFrom: '2027-01-15' });
    const get = (number: string) => snapshot.documents.find(d => d.number === number)!;
    expect(get('FV20270101')).toMatchObject({ tax: 0, deliveryDate: '2027-01-14' });
    expect(get('FV20270102')).toMatchObject({ tax: 21000, deliveryDate: '2027-01-15' });
    expect(get('N-AUTO').metadata).toMatchObject({ registrationClaim: 'property', assetKind: 'car', deductibleTax: 168000 });
    expect(get('N-ZASOBY').metadata).toBeNull();
    const jan = reviewFiling(snapshot, '2027-01', 'DPHDP3');
    expect(jan.partialPeriod).toEqual({ from: '2027-01-15', to: '2027-01-31' });
    expect(jan.issues.filter(i => i.severity === 'blocker')).toEqual([]);
    expect(jan.issues).toContainEqual(expect.objectContaining({ code: 'registration_candidate', documentId: get('N-ZASOBY').id }));
    expect(jan.rows).toMatchObject({
      1: { base: 100000, tax: 21000 },
      40: { base: 10000, tax: 2100 },
      45: { tax: 168000 },
      47: { base: 1000000, tax: 210000 },
      50: { base: 20000 }, 51: { base: 20000 },
      63: { tax: 170100 }, 65: { tax: 149100 },
    });
    const kh = reviewFiling(snapshot, '2027-01', 'DPHKH1');
    expect(kh.statement.map(s => s.section).sort()).toEqual(['A4', 'B2', 'B3']);
    expect(kh.statement.find(s => s.section === 'B2')).toMatchObject({
      documents: [get('N-POMER').id], attributes: { pomer: 'A', zakl_dane1: 6000, dan1: 1260 },
    });
    expect(kh.statement.find(s => s.section === 'B3')?.documents).toEqual([get('N-PLNY').id]);
    const feb = reviewFiling(snapshot, '2027-02', 'DPHDP3');
    expect(feb.rows[45]).toBeUndefined();
    expect(feb.rows[47]).toBeUndefined();
    expect(feb.rows[65].tax).toBe(0);
    const history = (await pool.query(
      'SELECT period,filing_type,xml,calculation FROM vat_filing_versions WHERE user_id=$1 ORDER BY filing_type', [account.userId],
    )).rows;
    expect(history.map(r => [r.period, r.filing_type])).toEqual([['2027-01', 'DPHDP3'], ['2027-01', 'DPHKH1']]);
    expect(history[0].xml).toContain('zdobd_od="15.01.2027"');
    expect(history[0].calculation.rows[65].tax).toBe(149100);
    expect(history[1].xml).toContain('pomer="A"');
    expect(history[1].xml).not.toContain('zdobd_od');

    // Exercise the HTTP response after PostgreSQL commits the first January return.
    const { vatFilingRouter } = await import('../routes/vatFilings');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { userId: account.userId }); next(); });
    app.use('/vat-filings', vatFilingRouter);
    const params = { period: '2027-01', type: 'DPHDP3', mode: 'original' };
    const preview = await request(app).post('/vat-filings/review').send(params).expect(200);
    expect(preview.body.review.partialPeriod).toEqual({ from: '2027-01-15', to: '2027-01-31' });
    const saved = await request(app).post('/vat-filings/versions')
      .send({ ...params, snapshotHash: preview.body.snapshotHash }).expect(201);
    expect(saved.body).toMatchObject({
      id: expect.any(String), period: '2027-01', filing_type: 'DPHDP3', filing_mode: 'original',
      status: 'draft', submitted_on: null, archived_at: null, schema_version: expect.any(String),
    });
    const list = await request(app).get('/vat-filings/versions').expect(200);
    expect(list.body).toHaveLength(history.length + 1);
    expect(list.body).toContainEqual(expect.objectContaining(saved.body));
    const download = await request(app).get('/vat-filings/versions/' + saved.body.id + '/xml').expect(200);
    expect(download.text).toContain('zdobd_od="15.01.2027"');
  });

  it('shows 2026 non-payer revenue and a taxable January sale alongside either car deduction', async () => {
    const { selectSeedScenarios } = await import('./developmentSeed');
    const { dashboardRouter } = await import('../routes/dashboard');
    const { loadFilingSnapshot } = await import('../services/vatFilingData');
    const { reviewFiling } = await import('../services/vatFiling');
    const pair = await seed(pool, { ...options, email: secondEmail, scenarios: selectSeedScenarios('january') });
    expect(pair.map(a => a.scenario)).toEqual(['car_after', 'car_before']);
    for (const { scenario, userId } of pair) {
      const after = scenario === 'car_after';
      const effectiveFrom = after ? '2027-01-15' : '2027-01-25';
      const snapshot = await loadFilingSnapshot(pool, userId);
      expect(snapshot.profile).toMatchObject({ status: 'payer', frequency: 'monthly', effectiveFrom });
      expect(snapshot.documents).toHaveLength(14);
      const priorSales = snapshot.documents.filter(d => d.direction === 'issued' && d.issueDate.startsWith('2026-'));
      expect(priorSales).toHaveLength(12);
      for (const sale of priorSales) {
        expect(sale).toMatchObject({
          status: 'paid', tax: 0, total: sale.base, buckets: [{ rate: 0, tax: 0 }],
          metadata: { classification: 'nonpayer_domestic' },
        });
      }
      const sale = snapshot.documents.find(d => d.number === 'FV20270101')!;
      expect(sale).toMatchObject({
        direction: 'issued', deliveryDate: '2027-01-27', status: 'paid', paidAt: '2027-01-29',
        base: 100000, tax: 21000, total: 121000, buckets: [{ rate: 21, base: 100000, tax: 21000 }],
        metadata: { classification: 'domestic', taxPoint: '2027-01-27' },
      });

      const app = express();
      app.use((req, _res, next) => { Object.assign(req, { userId }); next(); });
      app.use('/dashboard', dashboardRouter);
      const { body } = await request(app).get('/dashboard').expect(200);
      const revenue: { month: string; revenue: number; invoiceCount: number }[] = body.monthlyRevenue;
      expect(revenue).toHaveLength(13);
      for (const [index, entry] of revenue.entries()) {
        const month = new Date(entry.month);
        expect([month.getFullYear(), month.getMonth()]).toEqual(index < 12 ? [2026, index] : [2027, 0]);
        expect(entry.invoiceCount).toBe(1);
        expect(entry.revenue).toBeGreaterThan(0);
      }
      const amounts = revenue.slice(0, 12).map(r => r.revenue);
      expect(new Set(amounts).size).toBeGreaterThan(1);
      expect(amounts.reduce((sum, amount) => sum + amount, 0)).toBe(1200000);
      expect(revenue[12].revenue).toBe(121000);

      const car = snapshot.documents.find(d => d.number === 'N-AUTO')!;
      expect(car).toMatchObject({
        direction: 'received', number: 'N-AUTO', deliveryDate: '2027-01-20', total: 1210000,
        metadata: {
          taxPoint: '2027-01-20', receivedDate: '2027-01-21', claimPeriod: '2027-01',
          assetKind: 'car', assetUseDate: '2027-01-20', deduction: 'full', deductibleTax: 210000,
        },
      });
      expect(car.metadata?.registrationClaim).toBe(after ? undefined : 'property');
      expect(car.metadata?.registrationDate).toBe(after ? undefined : effectiveFrom);
      const jan = reviewFiling(snapshot, '2027-01', 'DPHDP3');
      expect(jan.issues.filter(i => i.severity === 'blocker')).toEqual([]);
      expect(jan.partialPeriod).toEqual({ from: effectiveFrom, to: '2027-01-31' });
      expect(jan.rows[1]).toMatchObject({ base: 100000, tax: 21000, documents: [sale.id] });
      expect(jan.rows[50]).toBeUndefined();
      expect(jan.rows[51]).toBeUndefined();
      expect(jan.rows[after ? 40 : 45].tax).toBe(210000);
      expect(jan.rows[after ? 45 : 40]).toBeUndefined();
      expect(jan.rows[47]).toMatchObject({ base: 1000000, tax: 210000 });
      expect(jan.rows[65].tax).toBe(189000);
      const kh = reviewFiling(snapshot, '2027-01', 'DPHKH1');
      expect(kh.applicable).toBe(true);
      expect(kh.statement.map(r => r.section).sort()).toEqual(after ? ['A4', 'B2'] : ['A4']);
      expect(kh.statement.find(r => r.section === 'A4')).toMatchObject({
        documents: [sale.id], attributes: { zakl_dane1: 100000, dan1: 21000 },
      });
      const history = (await pool.query(
        'SELECT filing_type,xml FROM vat_filing_versions WHERE user_id=$1 AND period=$2 ORDER BY filing_type',
        [userId, '2027-01'],
      )).rows;
      expect(history.map(r => r.filing_type)).toEqual(['DPHDP3', 'DPHKH1']);
      expect(history[0].xml).toContain(after ? 'odp_tuz23_nar="210000"' : 'odp_rez_nar="210000"');
      expect(history[0].xml).toContain('od_maj="210000"');
      expect(history[1].xml).toContain('VetaA4');
      expect(history[1].xml.includes('VetaB2')).toBe(after);
      if (after) expect(history[1].xml).toContain('pomer="N"');
      const feb = reviewFiling(snapshot, '2027-02', 'DPHDP3');
      expect(feb.rows[47]).toBeUndefined();
      expect(feb.rows[63].tax).toBe(0);
    }
  });

  it('saves the expense and claim together and reconciles the dashboard with a real filing snapshot', async () => {
    const { expenseRouter } = await import('../routes/expenses');
    const { vatFilingRouter } = await import('../routes/vatFilings');
    const { loadFilingSnapshot } = await import('../services/vatFilingData');
    const { reviewFiling } = await import('../services/vatFiling');
    const [{ userId }] = await seed(pool, { ...options, email: secondEmail, scenarios: ['vat'] });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { userId }); next(); });
    app.use('/expenses', expenseRouter);
    app.use('/vat-filings', vatFilingRouter);
    const clientId = (await pool.query('SELECT id FROM clients WHERE user_id = $1 LIMIT 1', [userId])).rows[0].id;
    const sale = { clientId, supplierInvoiceNumber: 'TEST-DIRECT', amount: 1000, vatRate: 21,
      issueDate: '2027-01-30', dueDate: '2027-02-14', deliveryDate: '2027-01-29',
      vatBreakdown: [{ rate: 21, base: 1000, tax: 210 }] };
    const vatReview = { classification: 'domestic', deduction: 'full', receivedDate: '2027-02-02',
      vatId: 'CZ00000027', claimPeriod: '2027-02' };
    const summary = async () => (await request(app).get('/vat-filings/summary?period=2027-02').expect(200)).body;
    const before = await summary();
    await request(app).post('/expenses').send({ ...sale, vatReview: { ...vatReview, claimPeriod: '2027-01' } }).expect(422);
    const result = await request(app).post('/expenses').send({ ...sale, vatReview }).expect(201);
    const snapshot = await loadFilingSnapshot(pool, userId);
    const matching = snapshot.documents.filter(d => d.sourceNumber === 'TEST-DIRECT');
    expect(matching).toHaveLength(1);
    expect(matching[0].id).toBe(result.body.id);
    expect(matching[0].metadata).toMatchObject({ deductibleTax: 210, reviewedFingerprint: matching[0].fingerprint });
    expect(reviewFiling(snapshot, '2027-01', 'DPHDP3').rows[63].documents).not.toContain(result.body.id);
    const feb = reviewFiling(snapshot, '2027-02', 'DPHDP3');
    expect(feb.rows[40].documents).toContain(result.body.id);
    const after = await summary();
    expect(after.deduction).toBe(before.deduction + 210);
    expect(after.deduction).toBe(feb.rows[63].tax);
    expect(after.excess).toBe(feb.rows[65].tax);
  });

  it('rolls back a mid-seed SQL failure and allows the exact same request to succeed afterwards', async () => {
    // Scratch database only: fail in the second scenario, after core has finished.
    await pool.query("ALTER TABLE expenses ADD CONSTRAINT seed_test_failure CHECK(description <> 'Seed: mixed-supplier-rounding') NOT VALID");
    try {
      await expect(seed(pool, { ...options, email: retryEmail })).rejects.toThrow('seed_test_failure');
      expect((await pool.query('SELECT count(*) FROM users WHERE email=ANY($1::text[])', [retryEmails])).rows[0].count).toBe('0');
    } finally { await pool.query('ALTER TABLE expenses DROP CONSTRAINT seed_test_failure'); }
    const [created] = await seed(pool, { ...options, email: retryEmail });
    expect((await pool.query('SELECT count(*) FROM invoices WHERE user_id=$1', [created.userId])).rows[0].count).toBe('10');
  });
});
