import { Router, Response } from 'express';
import { query } from '../db/init';
import { flatTaxEnabled } from '../utils/vatStatus';
import { AuthRequest } from '../middleware/auth';

export const dashboardRouter: ReturnType<typeof Router> = Router();

// Get dashboard statistics
dashboardRouter.get('/', async (req: AuthRequest, res: Response) => {
  try {
    // Refresh statuses before reading statistics and recent invoices.
    // Only sent invoices owned by this user can become overdue.
    await query(`
      UPDATE invoices
      SET status = 'overdue', updated_at = CURRENT_TIMESTAMP
      WHERE user_id = $1 AND status = 'sent' AND due_date < CURRENT_DATE
    `, [req.userId]);

    // Get overall statistics
    const statsResult = await query(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'draft') as draft_count,
        COUNT(*) FILTER (WHERE status = 'sent') as sent_count,
        COUNT(*) FILTER (WHERE status = 'paid') as paid_count,
        COUNT(*) FILTER (WHERE status = 'overdue') as overdue_count,
        COUNT(*) FILTER (WHERE status = 'cancelled') as cancelled_count,
        COALESCE(SUM(CASE WHEN currency = 'CZK' THEN total ELSE COALESCE(total_czk, 0) END) FILTER (WHERE status IN ('sent', 'overdue')), 0) as outstanding_amount,
        COALESCE(SUM(CASE WHEN currency = 'CZK' THEN total ELSE COALESCE(total_czk, 0) END) FILTER (WHERE status = 'overdue'), 0) as overdue_amount,
        COALESCE(SUM(CASE WHEN currency = 'CZK' THEN total ELSE COALESCE(total_czk, 0) END) FILTER (WHERE status = 'paid'), 0) as paid_amount,
        COALESCE(SUM(CASE WHEN currency = 'CZK' THEN total ELSE COALESCE(total_czk, 0) END) FILTER (WHERE status = 'paid' AND paid_at >= date_trunc('month', CURRENT_DATE)), 0) as paid_this_month
      FROM invoices
      WHERE user_id = $1
    `, [req.userId]);

    const stats = statsResult.rows[0];

    // Get recent invoices
    const recentResult = await query(`
      SELECT i.id, i.invoice_number, i.status, i.currency, i.total, i.issue_date, i.due_date,
             c.company_name as client_name
      FROM invoices i
      JOIN clients c ON i.client_id = c.id
      WHERE i.user_id = $1
      ORDER BY i.created_at DESC
      LIMIT 10
    `, [req.userId]);

    // Monthly revenue across every year the user has data for — the dashboard
    // chart's year picker needs full calendar years, not a rolling 12-month window.
    const revenueResult = await query(`
      SELECT
        date_trunc('month', paid_at) as month,
        SUM(CASE WHEN currency = 'CZK' THEN total ELSE COALESCE(total_czk, 0) END) as revenue,
        COUNT(*) as invoice_count
      FROM invoices
      WHERE user_id = $1
        AND status = 'paid'
        AND paid_at IS NOT NULL
      GROUP BY date_trunc('month', paid_at)
      ORDER BY month ASC
    `, [req.userId]);

    // Monthly expenses, bucketed by payment date and converted to CZK so the
    // series sits on the same timeline and in the same unit as revenue above.
    // paid_at falls back to issue_date for rows marked paid before it was tracked.
    const expensesResult = await query(`
      SELECT
        date_trunc('month', COALESCE(paid_at, issue_date)) as month,
        SUM(CASE WHEN currency = 'CZK' THEN total ELSE COALESCE(total_czk, 0) END) as expenses,
        COUNT(*) as expense_count
      FROM expenses
      WHERE user_id = $1
        AND status = 'paid'
      GROUP BY date_trunc('month', COALESCE(paid_at, issue_date))
      ORDER BY month ASC
    `, [req.userId]);

    // Get total expenses this year
    const yearlyExpensesResult = await query(`
      SELECT COALESCE(SUM(CASE WHEN currency = 'CZK' THEN total ELSE COALESCE(total_czk, 0) END), 0) as total_expenses
      FROM expenses
      WHERE user_id = $1
        AND status = 'paid'
        AND COALESCE(paid_at, issue_date) >= date_trunc('year', CURRENT_DATE)
    `, [req.userId]);

    // Get unmatched payments
    const unmatchedPaymentsResult = await query(`
      SELECT COUNT(*) as count
      FROM payments
      WHERE user_id = $1 AND invoice_id IS NULL
    `, [req.userId]);

    // Get paušální daň settings from users table
    const settingsResult = await query(`
      SELECT pausalni_dan_enabled, pausalni_dan_tier, pausalni_dan_limit,
             vat_payer, vat_filing_profile->>'status' AS vat_filing_status,
             vat_filing_profile->>'effectiveFrom' AS vat_effective_from
      FROM users
      WHERE id = $1
    `, [req.userId]);

    // Get total invoiced this year (all paid invoices, EUR converted to CZK)
    const yearlyInvoicedResult = await query(`
      SELECT COALESCE(SUM(
        CASE WHEN currency = 'CZK' THEN total ELSE COALESCE(total_czk, 0) END
      ), 0) as total_invoiced
      FROM invoices
      WHERE user_id = $1
        AND status = 'paid'
        AND paid_at >= date_trunc('year', CURRENT_DATE)
    `, [req.userId]);

    const pausalniDanSettings = settingsResult.rows[0] || { pausalni_dan_enabled: false, pausalni_dan_tier: 1, pausalni_dan_limit: 1000000 };
    const tier = pausalniDanSettings.pausalni_dan_tier || 1;
    const limit = pausalniDanSettings.pausalni_dan_limit || 1000000;
    const invoicedThisYear = parseFloat(yearlyInvoicedResult.rows[0].total_invoiced);

    res.json({
      stats: {
        draftCount: parseInt(stats.draft_count),
        sentCount: parseInt(stats.sent_count),
        paidCount: parseInt(stats.paid_count),
        overdueCount: parseInt(stats.overdue_count),
        cancelledCount: parseInt(stats.cancelled_count),
        outstandingAmount: parseFloat(stats.outstanding_amount),
        overdueAmount: parseFloat(stats.overdue_amount),
        paidAmount: parseFloat(stats.paid_amount),
        paidThisMonth: parseFloat(stats.paid_this_month)
      },
      recentInvoices: recentResult.rows.map(row => ({
        id: row.id,
        invoiceNumber: row.invoice_number,
        status: row.status,
        currency: row.currency,
        total: parseFloat(row.total),
        issueDate: row.issue_date,
        dueDate: row.due_date,
        clientName: row.client_name
      })),
      monthlyRevenue: revenueResult.rows.map(row => ({
        month: row.month,
        revenue: parseFloat(row.revenue),
        invoiceCount: parseInt(row.invoice_count)
      })),
      monthlyExpenses: expensesResult.rows.map(row => ({
        month: row.month,
        expenses: parseFloat(row.expenses),
        expenseCount: parseInt(row.expense_count)
      })),
      yearlyExpenses: parseFloat(yearlyExpensesResult.rows[0].total_expenses),
      unmatchedPayments: parseInt(unmatchedPaymentsResult.rows[0].count),
      pausalniDan: {
        enabled: flatTaxEnabled(pausalniDanSettings),
        tier: tier,
        limit: limit,
        invoicedThisYear: invoicedThisYear,
        remaining: Math.max(0, limit - invoicedThisYear)
      }
    });
  } catch (error) {
    console.error('Dashboard error:', error);
    res.status(500).json({ error: 'Failed to get dashboard data' });
  }
});

// Get quick stats for header
dashboardRouter.get('/quick-stats', async (req: AuthRequest, res: Response) => {
  try {
    const result = await query(`
      SELECT
        COUNT(*) FILTER (WHERE status IN ('sent', 'overdue')) as unpaid_count,
        COALESCE(SUM(CASE WHEN currency = 'CZK' THEN total ELSE COALESCE(total_czk, 0) END) FILTER (WHERE status IN ('sent', 'overdue')), 0) as unpaid_amount
      FROM invoices
      WHERE user_id = $1
    `, [req.userId]);

    res.json({
      unpaidCount: parseInt(result.rows[0].unpaid_count),
      unpaidAmount: parseFloat(result.rows[0].unpaid_amount)
    });
  } catch (error) {
    console.error('Quick stats error:', error);
    res.status(500).json({ error: 'Failed to get quick stats' });
  }
});
