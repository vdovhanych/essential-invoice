import type { PoolClient } from 'pg';
import { pool } from '../db/init';
import { flatTaxEnabled, todayInPrague, type TaxSettings } from '../utils/vatStatus';

interface Change {
  filing?: { status: string; effectiveFrom: string };
  vatPayer?: boolean;
  pausalniDanEnabled?: boolean;
}

// Both profile editors change VAT status. Lock the owner until the check and
// the profile write finish so a stale tab cannot re-enable an expired limit.
export async function updateTaxProfile<T>(
  userId: string,
  change: Change,
  write: (db: PoolClient, vatPayer: boolean, flatTax: boolean) => Promise<T>,
) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const { rows: [current] } = await db.query<TaxSettings>(
      `SELECT vat_payer, pausalni_dan_enabled, vat_filing_profile->>'status' AS vat_filing_status,
              vat_filing_profile->>'effectiveFrom' AS vat_effective_from
         FROM users WHERE id = $1 FOR UPDATE`, [userId],
    );
    if (!current) {
      await db.query('ROLLBACK');
      return { error: 'User not found', status: 404 } as const;
    }

    const today = todayInPrague();
    const previouslyEnabled = flatTaxEnabled(current, today);
    const status = change.filing?.status ?? current.vat_filing_status;
    const next = {
      vat_filing_status: status,
      vat_effective_from: change.filing?.effectiveFrom ?? current.vat_effective_from,
      vat_payer: status ? status === 'payer' : change.vatPayer ?? current.vat_payer,
      pausalni_dan_enabled: change.pausalniDanEnabled ?? previouslyEnabled,
    };
    const flatTax = flatTaxEnabled(next, today, previouslyEnabled);
    if (change.pausalniDanEnabled && !flatTax) {
      await db.query('ROLLBACK');
      return { error: 'flat_tax_unavailable_for_vat_payer', status: 409 } as const;
    }

    const data = await write(db, next.vat_payer, flatTax);
    await db.query('COMMIT');
    return { data } as const;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
