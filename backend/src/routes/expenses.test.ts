import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the database query function
const mockQuery = vi.fn();
const dbQuery = vi.fn();
const release = vi.fn();
vi.mock('../db/init.js', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  pool: { connect: async () => ({ query: dbQuery, release }) },
}));

const mockConvertEurToCzk = vi.fn();
vi.mock('../services/cnbExchangeRate', () => ({
  convertEurToCzk: (...args: unknown[]) => mockConvertEurToCzk(...args)
}));

// Import after mocking
import { profile } from '../test/fixtures/vatFiling';
import { normalizeDocument } from '../services/vatFilingData';
import { expenseRouter } from './expenses';
import express from 'express';
import request from 'supertest';

// Create test app
const app = express();
app.use(express.json({ limit: '10mb' }));

// Mock auth middleware
app.use((req, _res, next) => {
  (req as any).userId = 'test-user-id';
  next();
});

app.use('/expenses', expenseRouter);

describe('Expenses Routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('deduction at creation', () => {
    const row = {
      id: 'received', expense_number: 'N1', supplier_invoice_number: 'FV1', currency: 'CZK', status: 'unpaid',
      delivery_date: '2026-07-31', received_date: '2026-08-03', issue_date: '2026-08-01', due_date: '2026-08-20', amount: '150.00',
      vat_amount: '26.99', total: '176.99', client_id: null,
      vat_breakdown: [{ base: 100, rate: 21, tax: 20.99 }, { base: 50, rate: 12, tax: 6 }],
    };
    const review = { classification: 'domestic', deduction: 'partial', businessPercent: 50,
      receivedDate: '2026-08-03', claimPeriod: '2026-08', vatId: 'CZ00000027' };
    const body = { issueDate: row.issue_date, receivedDate: row.received_date, deliveryDate: row.delivery_date, dueDate: row.due_date,
      supplierInvoiceNumber: 'FV1', amount: 150, vatBreakdown: row.vat_breakdown, vatReview: review };
    beforeEach(() => {
      mockQuery.mockResolvedValueOnce({ rows: [{ count: '0' }] });
      dbQuery.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM users')) return { rows: [{ vat_filing_profile: profile, vat_payer: true }] };
        if (sql.includes('INSERT INTO expenses')) return { rows: [{ ...row }] };
        return { rows: [] };
      });
    });

    it('saves a proportional mixed-rate claim against the persisted fingerprint before commit', async () => {
      const r = await request(app).post('/expenses').send(body).expect(201);
      expect(r.body.deductibleTax).toBe(13.5);
      expect(dbQuery.mock.calls[0][0]).toBe('BEGIN');
      expect(dbQuery.mock.calls[1][1]).toEqual(['test-user-id']);
      expect(dbQuery.mock.calls[2][1][20]).toBe(row.received_date);
      const [sql, params] = dbQuery.mock.calls[3];
      expect(sql).toContain('WHERE id = $2 AND user_id = $3');
      expect(params.slice(1)).toEqual(['received', 'test-user-id']);
      expect(JSON.parse(params[0])).toMatchObject({
        ...review, taxPoint: row.delivery_date, deductibleTax: 13.5,
        reviewedFingerprint: normalizeDocument(row, 'received').fingerprint,
      });
      expect(dbQuery).toHaveBeenLastCalledWith('COMMIT');
      expect(release).toHaveBeenCalledOnce();
    });

    it.each([
      [{ businessPercent: 0 }, 'deduction_decision'],
      [{ businessPercent: 100 }, 'deduction_decision'],
      [{ deductibleTax: 5000 }, 'deduction_decision'],
      [{ claimPeriod: '2026-07' }, 'claim_period'],
      [{ claimPeriod: '2027-01' }, 'claim_period'],
      [{ receivedDate: '2026-02-30' }, 'receipt_date'],
      [{ receivedDate: '2026-08-04' }, 'receipt_date'],
      [{ classification: 'eu_service' }, 'unsupported_classification'],
      [{ vatId: 'DE123' }, 'cz_vat_required'],
    ])('rolls back invalid review fields %j', async (patch, code) => {
      const r = await request(app).post('/expenses').send({ ...body, vatReview: { ...review, ...patch } }).expect(422);
      expect(r.body.error).toBe(code);
      expect(dbQuery).toHaveBeenLastCalledWith('ROLLBACK');
      expect(release).toHaveBeenCalledOnce();
    });

    it('does not trust a payer status from the browser', async () => {
      dbQuery.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [
        { vat_filing_profile: { ...profile, status: 'identified' }, vat_payer: false },
      ] });
      const r = await request(app).post('/expenses').send({ ...body, vatPayer: true }).expect(422);
      expect(r.body.error).toBe('deduction_status');
      expect(dbQuery).toHaveBeenLastCalledWith('ROLLBACK');
    });

    it('rolls back the expense if writing the review fails', async () => {
      dbQuery.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM users')) return { rows: [{ vat_filing_profile: profile, vat_payer: true }] };
        if (sql.includes('INSERT INTO expenses')) return { rows: [{ ...row }] };
        if (sql.includes('UPDATE expenses')) throw new Error('test write failure');
        return { rows: [] };
      });
      const logger = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await request(app).post('/expenses').send(body).expect(500);
        expect(dbQuery).toHaveBeenLastCalledWith('ROLLBACK');
        expect(release).toHaveBeenCalledOnce();
      } finally { logger.mockRestore(); }
    });
  });

  it('rejects invalid receipt dates without querying the database', async () => {
    const body = { issueDate: '2026-02-01', dueDate: '2026-02-10', amount: 100, receivedDate: '2026-02-30' };
    await request(app).post('/expenses').send(body).expect(400);
    await request(app).put('/expenses/e1').send(body).expect(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  describe('GET /expenses', () => {
    it('should return list of expenses', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{
          id: 'exp-1',
          expense_number: 'N20260201',
          supplier_invoice_number: 'FV-001',
          status: 'unpaid',
          currency: 'CZK',
          client_id: 'client-1',
          client_name: 'Test Company',
          issue_date: '2026-02-01',
          due_date: '2026-02-15',
          delivery_date: null,
          received_date: '2026-02-09',
          amount: '1000.00',
          vat_rate: '21.00',
          vat_amount: '210.00',
          total: '1210.00',
          description: 'Test expense',
          notes: null,
          file_name: 'invoice.pdf',
          file_mime_type: 'application/pdf',
          paid_at: null,
          created_at: '2026-02-01T00:00:00Z',
          updated_at: '2026-02-01T00:00:00Z',
        }]
      });

      const response = await request(app).get('/expenses');

      expect(response.status).toBe(200);
      expect(response.body).toHaveLength(1);
      expect(response.body[0].receivedDate).toBe('2026-02-09');
      expect(response.body[0].expenseNumber).toBe('N20260201');
      expect(response.body[0].total).toBe(1210);
      expect(response.body[0].hasFile).toBe(true);
      // file_data should not be in list response
      expect(response.body[0].fileData).toBeUndefined();
    });

    it('should filter by status', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await request(app).get('/expenses?status=paid');

      const [sql, params] = mockQuery.mock.calls[0];
      expect(sql).toContain('e.status = $2');
      expect(params).toContain('paid');
    });
  });

  describe('GET /expenses/:id', () => {
    it('should return single expense with file data', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{
          id: 'exp-1',
          expense_number: 'N20260201',
          supplier_invoice_number: 'FV-001',
          status: 'unpaid',
          currency: 'CZK',
          client_id: 'client-1',
          client_name: 'Test Company',
          client_address: 'Test Address',
          client_ico: '12345678',
          client_dic: 'CZ12345678',
          client_email: 'test@test.cz',
          issue_date: '2026-02-01',
          due_date: '2026-02-15',
          delivery_date: null,
          amount: '1000.00',
          vat_rate: '21.00',
          vat_amount: '210.00',
          total: '1210.00',
          description: 'Test',
          notes: null,
          file_data: 'base64data',
          file_name: 'invoice.pdf',
          file_mime_type: 'application/pdf',
          paid_at: null,
          created_at: '2026-02-01T00:00:00Z',
          updated_at: '2026-02-01T00:00:00Z',
        }]
      });

      const response = await request(app).get('/expenses/exp-1');

      expect(response.status).toBe(200);
      expect(response.body.fileData).toBe('base64data');
      expect(response.body.clientName).toBe('Test Company');
    });

    it('should return 404 for non-existent expense', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const response = await request(app).get('/expenses/non-existent');

      expect(response.status).toBe(404);
    });
  });

  describe('POST /expenses', () => {
    it('should create an expense', async () => {
      // Mock for generateExpenseNumber COUNT query
      mockQuery.mockResolvedValueOnce({ rows: [{ count: '0' }] });
      // Mock for INSERT
      mockQuery.mockResolvedValueOnce({
        rows: [{
          id: 'new-exp',
          expense_number: 'N20260201',
          status: 'unpaid',
          total: '1210.00',
        }]
      });

      const response = await request(app)
        .post('/expenses')
        .send({
          issueDate: '2026-02-01',
          dueDate: '2026-02-15',
          amount: 1000,
          vatRate: 21,
          currency: 'CZK',
        });

      expect(response.status).toBe(201);
      expect(response.body.expenseNumber).toBe('N20260201');
      expect(response.body.status).toBe('unpaid');
    });

    it('should create expense with client', async () => {
      // Mock client check
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'client-1' }] });
      // Mock for generateExpenseNumber
      mockQuery.mockResolvedValueOnce({ rows: [{ count: '0' }] });
      // Mock INSERT
      mockQuery.mockResolvedValueOnce({
        rows: [{
          id: 'new-exp',
          expense_number: 'N20260201',
          status: 'unpaid',
          total: '1210.00',
        }]
      });

      const response = await request(app)
        .post('/expenses')
        .send({
          clientId: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
          issueDate: '2026-02-01',
          dueDate: '2026-02-15',
          amount: 1000,
          vatRate: 21,
        });

      expect(response.status).toBe(201);
    });

    it('should reject invalid amount', async () => {
      const response = await request(app)
        .post('/expenses')
        .send({
          issueDate: '2026-02-01',
          dueDate: '2026-02-15',
          amount: -100,
        });

      expect(response.status).toBe(400);
    });

    it('should reject missing required fields', async () => {
      const response = await request(app)
        .post('/expenses')
        .send({});

      expect(response.status).toBe(400);
    });

    it('should compute VAT correctly', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ count: '0' }] });
      mockQuery.mockResolvedValueOnce({
        rows: [{
          id: 'new-exp',
          expense_number: 'N20260201',
          status: 'unpaid',
          total: '1210.00',
        }]
      });

      await request(app)
        .post('/expenses')
        .send({
          issueDate: '2026-02-01',
          dueDate: '2026-02-15',
          amount: 1000,
          vatRate: 21,
        });

      // Assert the persisted columns, not values appearing anywhere in a mock response.
      const [sql, params] = mockQuery.mock.calls[1];
      expect(sql).toContain('INSERT INTO expenses');
      expect(params.slice(8, 12)).toEqual([1000, 21, 210, 1210]);
      expect(JSON.parse(params[19])).toEqual([{ rate: 21, base: 1000, tax: 210 }]);
    });

    it('stores a CZK equivalent for EUR expenses so dashboard totals stay in one currency', async () => {
      mockConvertEurToCzk.mockResolvedValueOnce({ czkAmount: 30250, rate: 25, rateDate: '2026-02-01' });
      mockQuery.mockResolvedValueOnce({ rows: [{ count: '0' }] });
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 'new-exp', expense_number: 'N20260201', status: 'unpaid', total: '1210.00' }]
      });

      const response = await request(app)
        .post('/expenses')
        .send({
          issueDate: '2026-02-01',
          dueDate: '2026-02-15',
          amount: 1000,
          vatRate: 21,
          currency: 'EUR',
        });

      expect(response.status).toBe(201);
      expect(mockConvertEurToCzk).toHaveBeenCalledWith(1210, '2026-02-01');
      const params = mockQuery.mock.calls[1][1];
      expect(params).toContain(25);
      expect(params).toContain(30250);
    });

    it('leaves the CZK equivalent unset for CZK expenses', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ count: '0' }] });
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 'new-exp', expense_number: 'N20260201', status: 'unpaid', total: '1210.00' }]
      });

      await request(app)
        .post('/expenses')
        .send({ issueDate: '2026-02-01', dueDate: '2026-02-15', amount: 1000, currency: 'CZK' });

      expect(mockConvertEurToCzk).not.toHaveBeenCalled();
      const params = mockQuery.mock.calls[1][1];
      // exchange_rate and total_czk precede the VAT breakdown and receipt date.
      expect(params.slice(17, 19)).toEqual([null, null]);
    });
  });

  describe('PUT /expenses/:id', () => {
    it('should update an unpaid expense', async () => {
      // Mock status check
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'unpaid' }] });
      // Mock for current values
      mockQuery.mockResolvedValueOnce({ rows: [{ amount: '1000.00', vat_rate: '21.00' }] });
      // Mock UPDATE
      mockQuery.mockResolvedValueOnce({
        rows: [{
          id: 'exp-1',
          expense_number: 'N20260201',
          status: 'unpaid',
          total: '2420.00',
        }]
      });

      const response = await request(app)
        .put('/expenses/exp-1')
        .send({
          amount: 2000,
          description: 'Updated',
          notes: 'Updated notes',
        });

      expect(response.status).toBe(200);
    });

    it('should reject editing a paid expense', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'paid' }] });

      const response = await request(app)
        .put('/expenses/exp-1')
        .send({ amount: 2000, description: 'test', notes: 'test' });

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('unpaid');
    });

    it('should return 404 for non-existent expense', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const response = await request(app)
        .put('/expenses/non-existent')
        .send({ amount: 2000, description: 'test', notes: 'test' });

      expect(response.status).toBe(404);
    });
  });

  describe('DELETE /expenses/:id', () => {
    it('should delete an expense', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'exp-1' }] });

      const response = await request(app).delete('/expenses/exp-1');

      expect(response.status).toBe(200);
      expect(response.body.message).toContain('deleted');
    });

    it('should return 404 for non-existent expense', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const response = await request(app).delete('/expenses/non-existent');

      expect(response.status).toBe(404);
    });
  });

  describe('POST /expenses/:id/mark-paid', () => {
    it('should mark expense as paid', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{
          id: 'exp-1',
          status: 'paid',
          paid_at: '2026-02-04T00:00:00Z',
        }]
      });

      const response = await request(app).post('/expenses/exp-1/mark-paid');

      expect(response.status).toBe(200);
      expect(response.body.message).toContain('paid');

      const [sql] = mockQuery.mock.calls[0];
      expect(sql).toContain("status = 'paid'");
      expect(sql).toContain('paid_at = CURRENT_TIMESTAMP');
    });

    it('should return 404 if already paid or not found', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const response = await request(app).post('/expenses/exp-1/mark-paid');

      expect(response.status).toBe(404);
    });
  });

  describe('POST /expenses/:id/mark-unpaid', () => {
    it('should mark expense as unpaid', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{
          id: 'exp-1',
          status: 'unpaid',
          paid_at: null,
        }]
      });

      const response = await request(app).post('/expenses/exp-1/mark-unpaid');

      expect(response.status).toBe(200);
      expect(response.body.message).toContain('unpaid');

      const [sql] = mockQuery.mock.calls[0];
      expect(sql).toContain("status = 'unpaid'");
      expect(sql).toContain('paid_at = NULL');
    });

    it('should return 404 if not paid or not found', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const response = await request(app).post('/expenses/exp-1/mark-unpaid');

      expect(response.status).toBe(404);
    });
  });

  describe('GET /expenses/:id/file', () => {
    it('should download attached file', async () => {
      const fileContent = Buffer.from('test file content').toString('base64');
      mockQuery.mockResolvedValueOnce({
        rows: [{
          file_data: fileContent,
          file_name: 'invoice.pdf',
          file_mime_type: 'application/pdf',
        }]
      });

      const response = await request(app).get('/expenses/exp-1/file');

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toContain('application/pdf');
      expect(response.headers['content-disposition']).toContain('invoice.pdf');
    });

    it('should return 404 if no file attached', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{
          file_data: null,
          file_name: null,
          file_mime_type: null,
        }]
      });

      const response = await request(app).get('/expenses/exp-1/file');

      expect(response.status).toBe(404);
      expect(response.body.error).toContain('No file');
    });

    it('should return 404 for non-existent expense', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const response = await request(app).get('/expenses/non-existent/file');

      expect(response.status).toBe(404);
    });
  });
});

it('returns date-only expense fields without a UTC day shift', async () => {
  mockQuery.mockResolvedValueOnce({rows:[{id:'e1',issue_date:new Date(2026,7,1),due_date:new Date(2026,7,15),delivery_date:new Date(2026,7,2),amount:'100',vat_rate:'21',vat_amount:'21',total:'121'}]});
  const response=await request(app).get('/expenses/e1');
  expect(response.body).toMatchObject({issueDate:'2026-08-01',dueDate:'2026-08-15',deliveryDate:'2026-08-02'});
});
