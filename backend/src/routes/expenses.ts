import { validDate } from '../services/vatFiling';
import { documentDate } from '../services/invoiceDocument';
import { expenseVatBreakdown, expenseVatTotals } from '../utils/expenseVat';
import { Router, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { pool, query } from '../db/init';
import { expenseDeduction, ExpenseReviewError } from '../services/expenseDeduction';
import { AuthRequest } from '../middleware/auth';
import { convertEurToCzk } from '../services/cnbExchangeRate';

export const expenseRouter: ReturnType<typeof Router> = Router();

// Generate expense number based on issue date
async function generateExpenseNumber(userId: string, issueDate: string, attempt: number = 0): Promise<string> {
  const date = new Date(issueDate);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const datePrefix = `N${year}${month}`;

  const result = await query(
    `SELECT COUNT(*) FROM expenses
     WHERE user_id = $1
     AND expense_number LIKE $2`,
    [userId, `${datePrefix}%`]
  );

  const count = parseInt(result.rows[0].count) + 1 + attempt;
  return `${datePrefix}${String(count).padStart(2, '0')}`;
}

// Get all expenses
expenseRouter.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const { status, clientId, from, to } = req.query;

    let sql = `
      SELECT e.id, e.expense_number, e.supplier_invoice_number, e.status, e.currency,
             e.client_id, e.issue_date, e.due_date, e.delivery_date, e.received_date,
             e.amount, e.vat_rate, e.vat_amount, e.total, e.vat_breakdown,
             e.exchange_rate, e.total_czk,
             e.description, e.notes, e.paid_at, e.created_at, e.updated_at,
             e.file_name, e.file_mime_type,
             c.company_name as client_name
      FROM expenses e
      LEFT JOIN clients c ON e.client_id = c.id
      WHERE e.user_id = $1
    `;
    const params: any[] = [req.userId];
    let paramIndex = 2;

    if (status) {
      sql += ` AND e.status = $${paramIndex++}`;
      params.push(status);
    }

    if (clientId) {
      sql += ` AND e.client_id = $${paramIndex++}`;
      params.push(clientId);
    }

    if (from) {
      sql += ` AND e.issue_date >= $${paramIndex++}`;
      params.push(from);
    }

    if (to) {
      sql += ` AND e.issue_date <= $${paramIndex++}`;
      params.push(to);
    }

    sql += ' ORDER BY e.issue_date DESC, e.created_at DESC';

    const result = await query(sql, params);

    const expenses = result.rows.map(row => ({
      id: row.id,
      expenseNumber: row.expense_number,
      supplierInvoiceNumber: row.supplier_invoice_number,
      status: row.status,
      currency: row.currency,
      clientId: row.client_id,
      clientName: row.client_name,
      issueDate: row.issue_date ? documentDate(row.issue_date) : row.issue_date,
      dueDate: row.due_date ? documentDate(row.due_date) : row.due_date,
      receivedDate: row.received_date ? documentDate(row.received_date) : null,
      deliveryDate: row.delivery_date ? documentDate(row.delivery_date) : row.delivery_date,
      amount: parseFloat(row.amount),
      vatRate: parseFloat(row.vat_rate),
      vatBreakdown: row.vat_breakdown,
      vatAmount: parseFloat(row.vat_amount),
      total: parseFloat(row.total),
      exchangeRate: row.exchange_rate ? parseFloat(row.exchange_rate) : null,
      totalCzk: row.total_czk ? parseFloat(row.total_czk) : null,
      description: row.description,
      notes: row.notes,
      hasFile: !!row.file_name,
      paidAt: row.paid_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));

    res.json(expenses);
  } catch (error) {
    console.error('Get expenses error:', error);
    res.status(500).json({ error: 'Failed to get expenses' });
  }
});

// Get single expense
expenseRouter.get('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const result = await query(
      `SELECT e.*, c.company_name as client_name, c.address as client_address,
              c.ico as client_ico, c.dic as client_dic, c.primary_email as client_email
       FROM expenses e
       LEFT JOIN clients c ON e.client_id = c.id
       WHERE e.id = $1 AND e.user_id = $2`,
      [req.params.id, req.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Expense not found' });
    }

    const row = result.rows[0];
    const expense = {
      id: row.id,
      expenseNumber: row.expense_number,
      supplierInvoiceNumber: row.supplier_invoice_number,
      status: row.status,
      currency: row.currency,
      clientId: row.client_id,
      clientName: row.client_name,
      clientAddress: row.client_address,
      clientIco: row.client_ico,
      clientDic: row.client_dic,
      clientEmail: row.client_email,
      issueDate: row.issue_date ? documentDate(row.issue_date) : row.issue_date,
      dueDate: row.due_date ? documentDate(row.due_date) : row.due_date,
      receivedDate: row.received_date ? documentDate(row.received_date) : null,
      deliveryDate: row.delivery_date ? documentDate(row.delivery_date) : row.delivery_date,
      amount: parseFloat(row.amount),
      vatRate: parseFloat(row.vat_rate),
      vatBreakdown: row.vat_breakdown,
      vatAmount: parseFloat(row.vat_amount),
      total: parseFloat(row.total),
      exchangeRate: row.exchange_rate ? parseFloat(row.exchange_rate) : null,
      totalCzk: row.total_czk ? parseFloat(row.total_czk) : null,
      description: row.description,
      notes: row.notes,
      fileData: row.file_data,
      fileName: row.file_name,
      fileMimeType: row.file_mime_type,
      paidAt: row.paid_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };

    res.json(expense);
  } catch (error) {
    console.error('Get expense error:', error);
    res.status(500).json({ error: 'Failed to get expense' });
  }
});

// Create expense
expenseRouter.post('/',
  body('vatBreakdown').optional().custom(v => { expenseVatBreakdown(v); return true; }),
  body('issueDate').isISO8601(),
  body('deliveryDate').optional({ values: 'falsy' }).isISO8601({ strict: true }),
  body('receivedDate').optional({ values: 'null' }).custom(validDate),
  body('dueDate').isISO8601(),
  body('amount').isNumeric().custom((value) => {
    if (parseFloat(value) <= 0) {
      throw new Error('Amount must be greater than 0');
    }
    return true;
  }),
  body('vatRate').optional().isNumeric(),
  body('currency').optional().isIn(['CZK', 'EUR']),
  body('clientId').optional({ values: 'falsy' }).isUUID(),
  body('supplierInvoiceNumber').optional({ values: 'null' }).isLength({ max: 100 }),
  body('description').optional({ values: 'null' }).isLength({ max: 300 }),
  body('notes').optional({ values: 'null' }).isLength({ max: 300 }),
  body('fileMimeType').optional({ values: 'null' }).isIn(['application/pdf', 'image/jpeg', 'image/png']),
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const {
      clientId, issueDate, dueDate, deliveryDate, receivedDate, currency = 'CZK',
      amount, vatRate = 21, supplierInvoiceNumber, vatReview,
      description, notes, fileData, fileName, fileMimeType
    } = req.body;

    try {
      let supplier: { company_name: string; dic: string | null } | undefined;
      // Use the same supplier fields that the VAT workspace fingerprints.
      if (clientId) {
        const clientCheck = await query(
          'SELECT id, company_name, dic FROM clients WHERE id = $1 AND user_id = $2',
          [clientId, req.userId]
        );
        supplier = clientCheck.rows[0];
        if (clientCheck.rows.length === 0) {
          return res.status(400).json({ error: 'Invalid client' });
        }
      }

      const breakdown = req.body.vatBreakdown ? expenseVatBreakdown(req.body.vatBreakdown) : null;
      const recorded = breakdown ? expenseVatTotals(breakdown) : null;
      if (recorded && recorded.amount !== Number(amount)) return res.status(400).json({error:'VAT breakdown base must equal amount'});
      const vatAmount = recorded?.vatAmount ?? parseFloat(amount) * (parseFloat(vatRate) / 100);
      const total = recorded?.total ?? parseFloat(amount) + vatAmount;

      // Fetch exchange rate for EUR expenses so dashboard totals can sum in CZK
      let exchangeRate: number | null = null;
      let totalCzk: number | null = null;
      if (currency === 'EUR') {
        const conversion = await convertEurToCzk(total, issueDate);
        if (conversion) {
          exchangeRate = conversion.rate;
          totalCzk = conversion.czkAmount;
        }
      }

      // Retry loop to handle race conditions with expense number generation
      const MAX_RETRIES = 3;
      let row;
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
          const expenseNumber = await generateExpenseNumber(req.userId!, issueDate, attempt);

          const insert = (run: typeof query) => run(
            `INSERT INTO expenses (user_id, client_id, expense_number, supplier_invoice_number,
             status, currency, issue_date, due_date, delivery_date,
             amount, vat_rate, vat_amount, total,
             description, notes, file_data, file_name, file_mime_type,
             exchange_rate, total_czk, vat_breakdown, received_date)
             VALUES ($1, $2, $3, $4, 'unpaid', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
             RETURNING *`,
            [req.userId, clientId || null, expenseNumber, supplierInvoiceNumber || null,
             currency, issueDate, dueDate, deliveryDate || null,
             amount, vatRate, vatAmount, total,
             description || null, notes || null,
             fileData || null, fileName || null, fileMimeType || null,
             exchangeRate, totalCzk, JSON.stringify(breakdown || [{rate:Number(vatRate),base:Number(amount),tax:Math.round(vatAmount*100)/100}]), receivedDate ?? null]
          );

          if (vatReview === undefined) {
            row = (await insert(query)).rows[0];
          } else {
            const db = await pool.connect();
            try {
              await db.query('BEGIN');
              const owner = await db.query(
                'SELECT vat_filing_profile, vat_payer FROM users WHERE id = $1 FOR SHARE', [req.userId],
              );
              row = (await insert((sql, params) => db.query(sql, params))).rows[0];
              const record = { ...row, client_name: supplier?.company_name, client_dic: supplier?.dic };
              const metadata = expenseDeduction(record, owner.rows[0]?.vat_filing_profile,
                owner.rows[0]?.vat_payer === true, vatReview);
              await db.query(
                'UPDATE expenses SET vat_filing = $1 WHERE id = $2 AND user_id = $3',
                [JSON.stringify(metadata), row.id, req.userId],
              );
              await db.query('COMMIT');
              row.vat_filing = metadata;
            } catch (error) {
              await db.query('ROLLBACK');
              throw error;
            } finally {
              db.release();
            }
          }
          break; // Success, exit retry loop
        } catch (err: any) {
          // Retry on duplicate key violation (race condition between concurrent requests)
          if (err.code === '23505' && err.constraint === 'expenses_user_expense_number_key' && attempt < MAX_RETRIES) {
            continue;
          }
          throw err;
        }
      }

      res.status(201).json({
        id: row.id,
        expenseNumber: row.expense_number,
        status: row.status,
        total: parseFloat(row.total),
        ...(row.vat_filing && { deductibleTax: row.vat_filing.deductibleTax }),
      });
    } catch (error) {
      if (error instanceof ExpenseReviewError) return res.status(422).json({ error: error.message });
      console.error('Create expense error:', error);
      res.status(500).json({ error: 'Failed to create expense' });
    }
  }
);

// Update expense
expenseRouter.put('/:id',
  body('vatBreakdown').optional().custom(v => { expenseVatBreakdown(v); return true; }),
  body('issueDate').optional().isISO8601(),
  body('deliveryDate').optional({ values: 'null' }).custom(validDate),
  body('receivedDate').optional({ values: 'null' }).custom(validDate),
  body('dueDate').optional().isISO8601(),
  body('amount').optional().isNumeric().custom((value) => {
    if (parseFloat(value) <= 0) {
      throw new Error('Amount must be greater than 0');
    }
    return true;
  }),
  body('vatRate').optional().isNumeric(),
  body('currency').optional().isIn(['CZK', 'EUR']),
  body('clientId').optional({ values: 'falsy' }).isUUID(),
  body('supplierInvoiceNumber').optional({ values: 'null' }).isLength({ max: 100 }),
  body('description').optional({ values: 'null' }).isLength({ max: 300 }),
  body('notes').optional({ values: 'null' }).isLength({ max: 300 }),
  body('fileMimeType').optional({ values: 'null' }).isIn(['application/pdf', 'image/jpeg', 'image/png']),
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    try {
      // Check expense exists and is unpaid
      const expenseCheck = await query(
        'SELECT status, currency, issue_date, total, amount, vat_rate, vat_amount, vat_breakdown FROM expenses WHERE id = $1 AND user_id = $2',
        [req.params.id, req.userId]
      );

      if (expenseCheck.rows.length === 0) {
        return res.status(404).json({ error: 'Expense not found' });
      }

      if (expenseCheck.rows[0].status !== 'unpaid') {
        return res.status(400).json({ error: 'Can only edit unpaid expenses' });
      }

      const {
        clientId, issueDate, dueDate, deliveryDate, receivedDate, currency,
        amount, vatRate, supplierInvoiceNumber,
        description, notes, fileData, fileName, fileMimeType
      } = req.body;

      // Verify client if provided
      if (clientId) {
        const clientCheck = await query(
          'SELECT id FROM clients WHERE id = $1 AND user_id = $2',
          [clientId, req.userId]
        );
        if (clientCheck.rows.length === 0) {
          return res.status(400).json({ error: 'Invalid client' });
        }
      }

      if (!req.body.vatBreakdown && expenseCheck.rows[0].vat_breakdown?.length > 1 && (amount !== undefined || vatRate !== undefined)) {
        return res.status(400).json({error:'Supply the recorded VAT breakdown when editing mixed VAT amounts'});
      }
      let breakdown = req.body.vatBreakdown ? expenseVatBreakdown(req.body.vatBreakdown) : null;
      // Recalculate VAT if amount or rate changed
      let vatAmount = null;
      let total = null;
      if (amount !== undefined || vatRate !== undefined) {
        // Need to get current values for any not provided
        const current = await query(
          'SELECT amount, vat_rate FROM expenses WHERE id = $1 AND user_id = $2',
          [req.params.id, req.userId]
        );
        const currentAmount = amount !== undefined ? parseFloat(amount) : parseFloat(current.rows[0].amount);
        const currentVatRate = vatRate !== undefined ? parseFloat(vatRate) : parseFloat(current.rows[0].vat_rate);
        vatAmount = currentAmount * (currentVatRate / 100);
        total = currentAmount + vatAmount;
      }

      if (breakdown) {
        const recorded = expenseVatTotals(breakdown);
        if (recorded.amount !== Number(amount ?? expenseCheck.rows[0].amount)) return res.status(400).json({error:'VAT breakdown base must equal amount'});
        vatAmount = recorded.vatAmount; total = recorded.total;
      } else if (total !== null) {
        breakdown = [{rate:Number(vatRate ?? expenseCheck.rows[0].vat_rate),base:Number(amount ?? expenseCheck.rows[0].amount),tax:Math.round(vatAmount! * 100)/100}];
      }
      // Re-derive the CZK equivalent whenever the total, currency or issue date
      // moves — any of the three changes what the conversion should be. Switching
      // back to CZK clears the stored rate instead of leaving a stale one behind.
      const existing = expenseCheck.rows[0];
      const recalcCzk = total !== null || currency !== undefined || issueDate !== undefined;
      let exchangeRate: number | null = null;
      let totalCzk: number | null = null;
      if (recalcCzk) {
        const effectiveCurrency = currency ?? existing.currency;
        if (effectiveCurrency === 'EUR') {
          const effectiveTotal = total ?? parseFloat(existing.total);
          const rawIssueDate = issueDate ?? existing.issue_date;
          const effectiveIssueDate = typeof rawIssueDate === 'string'
            ? rawIssueDate
            : new Date(rawIssueDate).toISOString().split('T')[0];
          const conversion = await convertEurToCzk(effectiveTotal, effectiveIssueDate);
          if (conversion) {
            exchangeRate = conversion.rate;
            totalCzk = conversion.czkAmount;
          }
        }
      }

      const result = await query(
        `UPDATE expenses SET
          client_id = COALESCE($1, client_id),
          supplier_invoice_number = COALESCE($2, supplier_invoice_number),
          currency = COALESCE($3, currency),
          issue_date = COALESCE($4, issue_date),
          due_date = COALESCE($5, due_date),
          delivery_date = COALESCE($6, delivery_date),
          amount = COALESCE($7, amount),
          vat_rate = COALESCE($8, vat_rate),
          vat_amount = COALESCE($9, vat_amount),
          total = COALESCE($10, total),
          description = $11,
          notes = $12,
          file_data = COALESCE($13, file_data),
          file_name = COALESCE($14, file_name),
          file_mime_type = COALESCE($15, file_mime_type),
          exchange_rate = CASE WHEN $16::boolean THEN $17::decimal ELSE exchange_rate END,
          total_czk = CASE WHEN $16::boolean THEN $18::decimal ELSE total_czk END,
          vat_breakdown = COALESCE($21::jsonb, vat_breakdown),
          received_date = CASE WHEN $23::boolean THEN $22::date ELSE received_date END,
          updated_at = CURRENT_TIMESTAMP
         WHERE id = $19 AND user_id = $20
         RETURNING *`,
        [
          clientId !== undefined ? (clientId || null) : undefined,
          supplierInvoiceNumber, currency, issueDate, dueDate, deliveryDate,
          amount, vatRate, vatAmount, total,
          description, notes,
          fileData, fileName, fileMimeType,
          recalcCzk, exchangeRate, totalCzk,
          req.params.id, req.userId, breakdown ? JSON.stringify(breakdown) : null,
          receivedDate ?? null, receivedDate !== undefined
        ]
      );

      res.json({
        id: result.rows[0].id,
        expenseNumber: result.rows[0].expense_number,
        status: result.rows[0].status,
        total: parseFloat(result.rows[0].total),
      });
    } catch (error) {
      console.error('Update expense error:', error);
      res.status(500).json({ error: 'Failed to update expense' });
    }
  }
);

// Delete expense
expenseRouter.delete('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const result = await query(
      'DELETE FROM expenses WHERE id = $1 AND user_id = $2 RETURNING id',
      [req.params.id, req.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Expense not found' });
    }

    res.json({ message: 'Expense deleted successfully' });
  } catch (error) {
    console.error('Delete expense error:', error);
    res.status(500).json({ error: 'Failed to delete expense' });
  }
});

// Mark expense as paid
expenseRouter.post('/:id/mark-paid', async (req: AuthRequest, res: Response) => {
  try {
    const result = await query(
      `UPDATE expenses SET
        status = 'paid',
        paid_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND user_id = $2 AND status = 'unpaid'
       RETURNING *`,
      [req.params.id, req.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Expense not found or already paid' });
    }

    res.json({ message: 'Expense marked as paid' });
  } catch (error) {
    console.error('Mark expense paid error:', error);
    res.status(500).json({ error: 'Failed to mark expense as paid' });
  }
});

// Mark expense as unpaid
expenseRouter.post('/:id/mark-unpaid', async (req: AuthRequest, res: Response) => {
  try {
    const result = await query(
      `UPDATE expenses SET
        status = 'unpaid',
        paid_at = NULL,
        updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND user_id = $2 AND status = 'paid'
       RETURNING *`,
      [req.params.id, req.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Expense not found or not paid' });
    }

    res.json({ message: 'Expense marked as unpaid' });
  } catch (error) {
    console.error('Mark expense unpaid error:', error);
    res.status(500).json({ error: 'Failed to mark expense as unpaid' });
  }
});

// Download file
expenseRouter.get('/:id/file', async (req: AuthRequest, res: Response) => {
  try {
    const result = await query(
      'SELECT file_data, file_name, file_mime_type FROM expenses WHERE id = $1 AND user_id = $2',
      [req.params.id, req.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Expense not found' });
    }

    const { file_data, file_name, file_mime_type } = result.rows[0];

    if (!file_data) {
      return res.status(404).json({ error: 'No file attached' });
    }

    const buffer = Buffer.from(file_data, 'base64');
    res.setHeader('Content-Type', file_mime_type);
    res.setHeader('Content-Disposition', `attachment; filename="${file_name}"`);
    res.send(buffer);
  } catch (error) {
    console.error('Download file error:', error);
    res.status(500).json({ error: 'Failed to download file' });
  }
});
