import { filingDeadline } from './vatFiling';

interface SubmittedReturn {
  id: string;
  period: string;
  submitted_on: string;
  payable: string | null;
  paid_on: string | null;
  paid_amount: string | null;
}

// Order must match the comparison baseline. Archived returns still count.
// Only the latest return sets the liability, but earlier payments carry over.
function balance(returns: SubmittedReturn[]) {
  const latest = returns[0];
  const payable = Number(latest.payable);
  if (latest.payable == null || !Number.isSafeInteger(payable) || payable < 0) return null;
  const entries = returns.flatMap(r => r.paid_on
    ? [{ versionId: r.id, paidOn: r.paid_on, amount: Number(r.paid_amount) }] : []);
  const paid = entries.reduce((sum, entry) => sum + entry.amount, 0);
  if (!payable && !paid) return null;
  return {
    versionId: latest.id, submittedOn: latest.submitted_on, payable, paid, entries,
    remaining: Math.max(payable - paid, 0),
  };
}

export async function vatPayments(db: { query: Function }, userId: string, period: string, lock = false) {
  // Lock all submitted returns for this period together when recording or
  // undoing a payment. Read past balances only for the overview reminders.
  const { rows } = await db.query(
    `SELECT id, period, to_char(submitted_on, 'YYYY-MM-DD') AS submitted_on,
            calculation #>> '{rows,64,tax}' AS payable,
            to_char(paid_on, 'YYYY-MM-DD') AS paid_on, paid_amount
       FROM vat_filing_versions
      WHERE user_id = $1 AND period ${lock ? '=' : '<='} $2
        AND filing_type = 'DPHDP3' AND submitted_on IS NOT NULL
      ORDER BY period DESC, submitted_on DESC, submission_recorded_at DESC, id DESC
      ${lock ? 'FOR UPDATE' : ''}`,
    [userId, period],
  );
  const grouped = new Map<string, SubmittedReturn[]>();
  for (const row of rows as SubmittedReturn[]) {
    const group = grouped.get(row.period) ?? [];
    group.push(row);
    grouped.set(row.period, group);
  }
  const selected = grouped.get(period);
  const payment = selected ? balance(selected) : null;
  grouped.delete(period);
  const outstanding = [];
  for (const [prior, versions] of grouped) {
    const due = balance(versions);
    if (due?.remaining) outstanding.push({ period: prior, remaining: due.remaining, deadline: filingDeadline(prior) });
  }
  return { payment, outstanding };
}
