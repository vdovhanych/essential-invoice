import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { todayInPrague } from '../utils/vatStatus';
import { profile } from '../test/fixtures/vatFiling';
// Opt-in integration test. Run only against a disposable localhost database.
const enabled = process.env.VAT_TEST_DATABASE_URL;
describe.skipIf(!enabled)('VAT filing migrations on real PostgreSQL', () => {
  it('initializes fresh schemas, upgrades legacy data twice, preserves totals and enforces immutable versions', async () => {
    const url = new URL(enabled!);
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.pathname !== '/essential_vat_test'
    )
      throw new Error('Use a disposable localhost essential_vat_test database');
    process.env.DB_HOST = url.hostname;
    process.env.DB_PORT = url.port;
    process.env.DB_NAME = 'essential_vat_test';
    process.env.DB_USER = url.username;
    process.env.DB_PASSWORD = url.password;
    const { initializeDatabase, pool } = await import('./init');
    try {
      await initializeDatabase();
      const db = await pool.connect();
      try {
        // Reproduce pre-filing schema without modifying monetary fields or VAT lines.
        await db.query('DROP TABLE vat_filing_versions');
        await db.query(
          'ALTER TABLE users DROP COLUMN vat_filing_profile; ALTER TABLE invoices DROP COLUMN vat_filing; ALTER TABLE expenses DROP COLUMN vat_filing; ALTER TABLE expenses DROP COLUMN vat_breakdown, DROP COLUMN received_date',
        );
        await db.query(
          "INSERT INTO users(id,email,password_hash,name,vat_payer) VALUES ('00000000-0000-4000-8000-000000000001','migration@example.invalid','unused','Synthetic',true)",
        );
        await db.query(
          "INSERT INTO expenses(id,user_id,expense_number,issue_date,due_date,amount,vat_rate,vat_amount,total) VALUES ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','LEGACY','2026-08-01','2026-08-15',100.01,21,21.01,121.02)",
        );
      } finally {
        db.release();
      }
      await initializeDatabase();
      await initializeDatabase();
      const { rows } = await pool.query(
        "SELECT amount,vat_amount,total,vat_breakdown,vat_filing,received_date FROM expenses WHERE expense_number='LEGACY'",
      );
      expect(rows[0]).toMatchObject({
        amount: '100.01',
        vat_amount: '21.01',
        total: '121.02',
        vat_filing: null,
        received_date: null,
        vat_breakdown: [{ rate: 21, base: 100.01, tax: 21.01 }],
      });
      expect(
        (await pool.query('SELECT vat_filing_profile FROM users')).rows[0]
          .vat_filing_profile,
      ).toBeNull();
      const version = await pool.query(
        "INSERT INTO vat_filing_versions(user_id,period,filing_type,filing_mode,schema_version,snapshot,snapshot_hash,calculation,validation,xml) VALUES ('00000000-0000-4000-8000-000000000001','2026-08','DPHDP3','original','03.01.03','{}','hash','{}','{}','original bytes') RETURNING id",
      );
      // A pre-status export has no evidence of submission. Migration must
      // preserve the original bytes and must remain safe on every startup.
      await pool.query(`ALTER TABLE vat_filing_versions
        DROP COLUMN submitted_on CASCADE, DROP COLUMN submission_recorded_at CASCADE, DROP COLUMN archived_at,
        DROP COLUMN paid_amount, DROP COLUMN paid_on`);
      await initializeDatabase();
      await initializeDatabase();
      await expect(
        pool.query('UPDATE vat_filing_versions SET xml=$1 WHERE id=$2', [
          'changed',
          version.rows[0].id,
        ]),
      ).rejects.toThrow('immutable');
      expect(
        (
          await pool.query('SELECT xml FROM vat_filing_versions WHERE id=$1', [
            version.rows[0].id,
          ])
        ).rows[0].xml,
      ).toBe('original bytes');

      const { vatFilingRouter } = await import('../routes/vatFilings');
      const owner = '00000000-0000-4000-8000-000000000001';
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => { Object.assign(req, { userId: req.headers['x-test-user'] || owner }); next(); });
      app.use(vatFilingRouter);
      const legacy = '/versions/' + version.rows[0].id;
      const today = todayInPrague();
      const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
      await pool.query('UPDATE users SET vat_filing_profile = $1 WHERE id = $2', [JSON.stringify(profile), owner]);
      const review = async () => (await request(app).post('/review')
        .send({ period: '2026-08', type: 'DPHDP3' }).expect(200)).body;
      const mark = (path: string, submittedOn = today) =>
        request(app).post(path + '/mark-submitted').send({ submittedOn });
      const remove = (path: string) => request(app).delete(path).send({ confirm: true });
      const create = async (tax = 0) => {
        const { rows } = await pool.query(`INSERT INTO vat_filing_versions
          (user_id,period,filing_type,filing_mode,schema_version,snapshot,snapshot_hash,calculation,validation,xml,created_at)
          VALUES ($1,'2026-08','DPHDP3','replacement','03.01.03','{}','hash',$2::jsonb,'{}','new bytes',now() - interval '3 days')
          RETURNING id`, [owner, JSON.stringify({ rows: { 64: { tax } } })]);
        return '/versions/' + rows[0].id;
      };

      expect((await request(app).get('/versions').expect(200)).body[0])
        .toMatchObject({ status: 'draft', submitted_on: null, paid_on: null, paid_amount: null });
      expect((await review()).previousId).toBeNull();
      await mark(legacy, yesterday).expect(400);
      await mark(legacy).set('x-test-user', '00000000-0000-4000-8000-000000000099').expect(404);
      expect((await mark(legacy).expect(200)).body).toMatchObject({ status: 'submitted', submitted_on: today });
      await mark(legacy).expect(409);
      await remove(legacy).expect(409);
      await request(app).post(legacy + '/archive').expect(200);
      await remove(legacy).expect(409);
      await expect(pool.query('DELETE FROM vat_filing_versions WHERE id=$1', [version.rows[0].id])).rejects.toThrow('immutable');
      await expect(pool.query('UPDATE vat_filing_versions SET submitted_on=NULL WHERE id=$1', [version.rows[0].id])).rejects.toThrow('immutable');
      await initializeDatabase();
      expect((await request(app).get(legacy).expect(200)).body).toMatchObject({ status: 'archived', submitted_on: today });
      expect((await request(app).get(legacy + '/xml').expect(200)).text).toBe('original bytes');
      await mark(await create(), yesterday).expect(200);
      const draft = await create();
      expect((await review()).previousId).toBe(version.rows[0].id);
      expect((await request(app).post(legacy + '/restore').expect(200)).body.status).toBe('submitted');
      const replacement = await create(250);
      await mark(replacement).expect(200);
      expect((await review()).previousId).toBe(replacement.split('/').pop());

      const paymentPath = '/payments/2026-08';
      const payment = { versionId: replacement.split('/').pop(), paidOn: today, amount: 250 };
      await request(app).put(paymentPath).set('x-test-user', '00000000-0000-4000-8000-000000000099')
        .send(payment).expect(409);
      const competing = await Promise.all([1, 2].map(() => request(app).put(paymentPath).send(payment)));
      expect(competing.map(r => r.status).sort()).toEqual([204, 409]);
      await request(app).post(replacement + '/archive').expect(200);
      await initializeDatabase();
      expect((await request(app).get(replacement).expect(200)).body)
        .toMatchObject({ paid_on: today, paid_amount: 250, status: 'archived' });
      const higher = await create(300);
      await mark(higher).expect(200);
      const overview = async () => (await request(app).get('/period?period=2026-08').expect(200)).body;
      expect((await overview()).payment).toMatchObject({ payable: 300, paid: 250, remaining: 50 });
      const topUp = { ...payment, versionId: higher.split('/').pop(), amount: 50 };
      await request(app).put(paymentPath).send(topUp).expect(204);
      expect((await overview()).payment.remaining).toBe(0);
      await request(app).delete(paymentPath).send({ ...payment, confirm: true }).expect(409);
      await request(app).delete(paymentPath).send({ ...topUp, confirm: true }).expect(204);
      expect((await overview()).payment.remaining).toBe(50);
      expect((await request(app).get(higher + '/xml').expect(200)).text).toBe('new bytes');

      await request(app).post(draft + '/archive').expect(200);
      await mark(draft).expect(409);
      await remove(draft).expect(409);
      expect((await request(app).post(draft + '/restore').expect(200)).body.status).toBe('draft');
      await remove(draft).expect(204);
      await request(app).get(draft + '/xml').expect(404);
      const racing = await create();
      const [submitted, deleted] = await Promise.all([mark(racing), remove(racing)]);
      expect([[200, 409], [404, 204]]).toContainEqual([submitted.status, deleted.status]);

      // Verify the source dates and attachment marker through the actual API
      // after upgrading a database that did not have a receipt date column.
      const { expenseRouter } = await import('../routes/expenses');
      app.use('/expenses', expenseRouter);
      const source = {
        issueDate: '2026-08-01', deliveryDate: '2026-07-31', receivedDate: '2026-08-03',
        dueDate: '2026-08-15', supplierInvoiceNumber: '01234', amount: 150,
        vatBreakdown: [{ rate: 21, base: 100, tax: 20.99 }, { rate: 12, base: 50, tax: 6 }],
        fileName: 'invoice.pdf', fileData: 'eA==', fileMimeType: 'application/pdf',
      };
      const { id } = (await request(app).post('/expenses').send({
        ...source, vatReview: { classification: 'domestic', deduction: 'full', claimPeriod: '2026-08',
          receivedDate: source.receivedDate, vatId: 'CZ00000027' },
      }).expect(201)).body;
      const path = '/expenses/' + id;
      expect((await request(app).get(path).expect(200)).body).toMatchObject(source);
      const workspace = async () => (await request(app).get('/workspace').expect(200)).body.documents
        .find((d: { id: string }) => d.id === id);
      const saved = await workspace();
      expect(saved).toMatchObject({ receivedDate: source.receivedDate, hasFile: true,
        metadata: { reviewedFingerprint: saved.fingerprint, deductibleTax: 26.99 } });
      expect(saved).not.toHaveProperty('fileData');
      await request(app).put(path).send({ receivedDate: '2026-09-01' }).expect(200);
      const updated = await workspace();
      expect(updated.receivedDate).toBe('2026-09-01');
      expect(updated.fingerprint).not.toBe(saved.fingerprint);
      await request(app).put(path).send({ notes: 'Keep receipt' }).expect(200);
      expect((await workspace()).receivedDate).toBe('2026-09-01');
      await request(app).put(path).send({ receivedDate: null }).expect(200);
      expect((await request(app).get(path).expect(200)).body.receivedDate).toBeNull();

      await pool.query('DELETE FROM users WHERE id=$1', [owner]);
      expect((await pool.query('SELECT id FROM vat_filing_versions WHERE user_id=$1', [owner])).rows).toHaveLength(0);
    } finally {
      await pool.end();
    }
  }, 30000);
});
