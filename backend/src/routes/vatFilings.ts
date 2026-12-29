import { validCzechVatId } from '../utils/filingVatId';
import { vatPayments } from '../services/vatPayment';
import { vatRegister } from '../services/vatRegister';
import { documentPlacement } from '../services/vatPlacement';
import type { FilingIssue, FilingReview, FilingSnapshot } from '../services/vatFilingTypes';
import { filingProfileDefaults } from '../services/vatFilingDefaults';
import { expenseVatBreakdown, expenseVatTotals } from '../utils/expenseVat';
import { Router, type Response } from 'express';
import { updateTaxProfile } from '../services/userTaxSettings';
import { todayInPrague } from '../utils/vatStatus';
import { pool, query } from '../db/init';
import type { AuthRequest } from '../middleware/auth';
import { loadFilingSnapshot, fingerprint } from '../services/vatFilingData';
import {
  claimsVat,
  filingAmounts,
  validBusinessPercent,
} from '../services/vatDeduction';
import {
  filingDeadline,
  periodBounds,
  reviewFiling,
  supportedPeriods,
  validDate,
} from '../services/vatFiling';
import { generateFilingXml, validateFilingXml } from '../services/vatFilingXml';
import { filingTypes, type FilingType, type FilingDocument } from '../services/vatFilingTypes';
import codeLists from '../services/vatSchemas/codeLists.json';
import { getEurCzkRate } from '../services/cnbExchangeRate';

export const vatFilingRouter: ReturnType<typeof Router> = Router();
const uuid = (v: unknown) =>
  typeof v === 'string' &&
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const fail = (res: any) =>
  res.status(500).json({ error: 'vat_service_failed' });
async function transaction<T>(
  userId: string,
  work: (db: any) => Promise<T>,
): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const value = await work(db);
    await db.query('COMMIT');
    return value;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
const parameters = (body: any) => {
  if (
    !body ||
    typeof body.period !== 'string' ||
    !filingTypes.includes(body.type) ||
    !['original', 'replacement'].includes(body.mode || 'original')
  )
    throw new Error('parameters');
  periodBounds(body.period);
  return {
    period: body.period,
    type: body.type as FilingType,
    mode: body.mode || 'original',
  };
};
vatFilingRouter.get('/workspace', async (req: AuthRequest, res) => {
  try {
    res.json(
      await transaction(req.userId!, async (db) => {
        const snapshot = await loadFilingSnapshot(db, req.userId!);
        const { rows } = await db.query(
          `SELECT name, email, company_dic, company_address, vat_payer,
                  ARRAY(SELECT id FROM expenses WHERE user_id = $1 AND file_name IS NOT NULL AND file_data IS NOT NULL) AS attachments
             FROM users WHERE id = $1`,
          [req.userId],
        );
        const attachments = new Set(rows[0]?.attachments);
        return {
          ...snapshot,
          documents: snapshot.documents.map(d => d.direction === 'received' && attachments.has(d.id)
            ? { ...d, hasFile: true } : d),
          profileDefaults: filingProfileDefaults(rows[0] || {}),
          profileSourceAddress: rows[0]?.company_address || '',
        };
      }),
    );
  } catch {
    fail(res);
  }
});
vatFilingRouter.get('/code-lists', (_req, res) =>
  res.json({
    offices: codeLists.ufo.rows,
    branches: codeLists.pracufo.rows,
    countries: codeLists.zeme.rows,
    activities: codeLists.okec.rows.filter(
      (r) =>
        r.d_pocpl <= supportedPeriods.to &&
        (!r.d_ukopl || r.d_ukopl >= supportedPeriods.from),
    ),
  }),
);
vatFilingRouter.put('/profile', async (req: AuthRequest, res) => {
  const p = { ...req.body, houseOrientation: req.body?.houseOrientation ?? '' };
  const fields = [
    'vatId',
    'firstName',
    'lastName',
    'street',
    'houseNumber',
    'houseOrientation',
    'city',
    'postcode',
    'taxOffice',
    'taxOfficeBranch',
    'activityCode',
    'email',
    'effectiveFrom',
  ];
  if (
    !p ||
    !['payer', 'identified', 'nonpayer'].includes(p.status) ||
    !['individual', 'legal'].includes(p.personType) ||
    !['monthly', 'quarterly'].includes(p.frequency) ||
    fields.some((k) => typeof p[k] !== 'string' || p[k].length > 150) ||
    ((p.status !== 'nonpayer' || p.effectiveFrom !== '') && !validDate(p.effectiveFrom)) ||
    (p.quarterlyApprovalYear !== undefined &&
      (p.status !== 'payer' || p.frequency !== 'quarterly' ||
        !p.effectiveFrom || p.quarterlyApprovalYear !== Number(p.effectiveFrom.slice(0, 4)) + 1))
  )
    return res.status(400).json({ error: 'profile_invalid' });
  const clean = Object.fromEntries(
    [...fields, 'status', 'personType', 'frequency', 'quarterlyApprovalYear'].map((k) => [k, p[k]]),
  );
  try {
    const result = await updateTaxProfile(req.userId!, { filing: p }, (db, payer, flatTax) =>
      db.query(
        `UPDATE users SET vat_filing_profile = $1, vat_payer = $2,
           pausalni_dan_enabled = $3, updated_at = CURRENT_TIMESTAMP WHERE id = $4`,
        [JSON.stringify(clean), payer, flatTax, req.userId],
      ),
    );
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(clean);
  } catch {
    fail(res);
  }
});
vatFilingRouter.put(
  '/documents/:direction/:id',
  async (req: AuthRequest, res) => {
    const { direction, id } = req.params;
    const m = req.body;
    if (!['issued', 'received'].includes(String(direction)) || !uuid(id))
      return res.status(400).json({ error: 'document_invalid' });
    const fields = [
      'country',
      'vatId',
      'taxPoint',
      'receivedDate',
      'reference',
      'claimPeriod',
      'reverseChargeCode',
      'exchangeRateDate',
    ];
    if (
      !m ||
      fields.some((k) => typeof m[k] !== 'string' || m[k].length > 150) ||
      ![
        'domestic',
        'domestic_reverse_charge',
        'eu_service',
        'nonpayer_domestic',
        'unsupported',
      ].includes(m.classification) ||
      !['business', 'consumer'].includes(m.counterpartyType) ||
      !['ordinary', 'advance', 'correction', 'other'].includes(
        m.documentKind,
      ) ||
      !['unknown', 'full', 'none', 'partial'].includes(m.deduction) ||
      !['cnb', 'recorded'].includes(m.exchangeRateSource) ||
      ![m.exchangeRate, m.deductibleTax].every(
        (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
      )
    )
      return res.status(400).json({ error: 'metadata_invalid' });
    if (
      ['taxPoint', 'receivedDate', 'exchangeRateDate'].some(
        (k) => m[k] && !validDate(m[k]),
      )
    )
      return res.status(400).json({ error: 'metadata_invalid' });
    if (
      (m.deduction === 'partial' &&
        (direction !== 'received' ||
          !validBusinessPercent(m.businessPercent))) ||
      (m.deduction !== 'partial' && m.businessPercent !== undefined) ||
      (m.assetKind !== undefined &&
        (direction !== 'received' ||
          !claimsVat(m) ||
          !['movable', 'immovable', 'car'].includes(m.assetKind) ||
          !validDate(m.assetUseDate))) ||
      (m.assetKind === undefined && m.assetUseDate !== undefined) ||
      (m.registrationClaim !== undefined &&
        (direction !== 'received' ||
          !claimsVat(m) ||
          m.classification !== 'domestic' ||
          !['property', 'investment'].includes(m.registrationClaim) ||
          (m.registrationClaim === 'investment' && !m.assetKind) ||
          !validDate(m.registrationDate) ||
          m.claimPeriod !== m.registrationDate.slice(0, 7))) ||
      (m.registrationClaim === undefined && m.registrationDate !== undefined)
    )
      return res.status(400).json({ error: 'metadata_invalid' });
    if (m.claimPeriod) {
      try {
        periodBounds(m.claimPeriod);
      } catch {
        return res.status(400).json({ error: 'metadata_invalid' });
      }
    }
    let buckets: ReturnType<typeof expenseVatBreakdown> | undefined;
    if (m.buckets !== undefined) {
      try {
        if (direction !== 'received') throw new Error();
        buckets = expenseVatBreakdown(m.buckets);
      } catch {
        return res.status(400).json({ error: 'breakdown_invalid' });
      }
    }
    try {
      const saved = await transaction(req.userId!, async (db) => {
        const table = direction === 'issued' ? 'invoices' : 'expenses';
        await db.query(
          `SELECT id FROM ${table} WHERE id = $1 AND user_id = $2 FOR UPDATE`,
          [id, req.userId],
        );
        const snapshot = await loadFilingSnapshot(db, req.userId!);
        let d = snapshot.documents.find(
          (d) => d.id === id && d.direction === direction,
        );
        if (!d) return null;
        if (m.fingerprint !== d.fingerprint) return false;
        // Inline decisions must not overwrite a review saved in another tab.
        if (m.snapshotHash !== undefined && fingerprint(snapshot) !== m.snapshotHash)
          return 'review_changed';
        if (
          m.registrationClaim &&
          (snapshot.profile?.status !== 'payer' ||
            snapshot.profile.effectiveFrom !== m.registrationDate)
        )
          return 'review_changed';
        if (buckets) {
          const totals = expenseVatTotals(buckets);
          if (
            totals.amount !== d.base ||
            totals.vatAmount !== d.tax ||
            totals.total !== d.total
          )
            return 'breakdown_totals';
          await db.query(
            'UPDATE expenses SET vat_breakdown = $1 WHERE id = $2 AND user_id = $3',
            [JSON.stringify(buckets), id, req.userId],
          );
          // Confirm metadata against the new source in the same transaction.
          d = (await loadFilingSnapshot(db, req.userId!)).documents.find(
            (doc) => doc.id === id && doc.direction === direction,
          )!;
        }
        const clean = Object.fromEntries(
          [
            ...fields,
            'classification',
            'counterpartyType',
            'documentKind',
            'deduction',
            'deductibleTax',
            'businessPercent',
            'registrationClaim',
            'registrationDate',
            'assetKind',
            'assetUseDate',
            'exchangeRate',
            'exchangeRateSource',
          ].map((k) => [k, m[k]]),
        );
        if (m.deduction === 'partial' || m.registrationClaim || m.assetKind ||
            (direction === 'received' && m.deduction === 'full' && m.calculateDeduction === true)) {
          const rate = d.currency === 'EUR' ? m.exchangeRate : 1;
          clean.deductibleTax = filingAmounts(d.buckets, m, rate).deductibleTax;
        }
        clean.reviewedFingerprint = d.fingerprint;
        await db.query(
          `UPDATE ${table} SET vat_filing = $1 WHERE id = $2 AND user_id = $3`,
          [JSON.stringify(clean), id, req.userId],
        );
        return clean;
      });
      if (saved === 'review_changed')
        return res.status(409).json({ error: 'review_changed' });
      if (saved === 'breakdown_totals')
        return res.status(422).json({ error: 'breakdown_totals' });
      if (saved === null) return res.status(404).json({ error: 'not_found' });
      if (saved === false)
        return res.status(409).json({ error: 'document_changed' });
      res.json(saved);
    } catch {
      fail(res);
    }
  },
);
vatFilingRouter.put(
  '/expenses/:id/breakdown',
  async (req: AuthRequest, res) => {
    if (!uuid(req.params.id))
      return res.status(404).json({ error: 'not_found' });
    let buckets: ReturnType<typeof expenseVatBreakdown> | undefined;
    try {
      buckets = expenseVatBreakdown(req.body.buckets);
    } catch {
      return res.status(400).json({ error: 'breakdown_invalid' });
    }
    try {
      const status = await transaction(req.userId!, async (db) => {
        await db.query(
          'SELECT id FROM expenses WHERE id = $1 AND user_id = $2 FOR UPDATE',
          [req.params.id, req.userId],
        );
        const snapshot = await loadFilingSnapshot(db, req.userId!);
        const d = snapshot.documents.find(
          (d) => d.id === req.params.id && d.direction === 'received',
        );
        if (!d) return 404;
        if (d.fingerprint !== req.body.fingerprint) return 409;
        const totals = expenseVatTotals(buckets);
        if (
          totals.amount !== d.base ||
          totals.vatAmount !== d.tax ||
          totals.total !== d.total
        )
          return 422;
        await db.query(
          'UPDATE expenses SET vat_breakdown = $1 WHERE id = $2 AND user_id = $3',
          [JSON.stringify(buckets), d.id, req.userId],
        );
        return 200;
      });
      res.status(status).json(
        status === 200
          ? { saved: true }
          : {
              error:
                status === 422
                  ? 'breakdown_totals'
                  : status === 409
                    ? 'document_changed'
                    : 'not_found',
            },
      );
    } catch {
      fail(res);
    }
  },
);
vatFilingRouter.get('/exchange-rate', async (req: AuthRequest, res) => {
  if (!validDate(req.query.date))
    return res.status(400).json({ error: 'date_invalid' });
  try {
    res.json(await getEurCzkRate(req.query.date));
  } catch {
    fail(res);
  }
});

// The dashboard uses the same return rows without serializing taxpayer
// details, rendering XML or reading version history.
vatFilingRouter.get(['/summary', '/register.xlsx'], async (req: AuthRequest, res) => {
  const period = req.query.period;
  if (typeof period !== 'string') return res.status(400).json({ error: 'filing_parameters' });
  let bounds;
  try {
    bounds = periodBounds(period);
  } catch {
    return res.status(400).json({ error: 'filing_parameters' });
  }

  try {
    const snapshot = await transaction(req.userId!, db => loadFilingSnapshot(db, req.userId!));
    const { profile } = snapshot;
    if (!profile || profile.status === 'nonpayer' || !validDate(profile.effectiveFrom))
      return res.status(409).json({ error: 'profile_required' });
    if (bounds.to < profile.effectiveFrom || bounds.quarter !== (profile.frequency === 'quarterly'))
      return res.status(400).json({ error: 'filing_parameters' });

    const review = reviewFiling(snapshot, period, 'DPHDP3');
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.path === '/register.xlsx') {
      if (req.query.snapshotHash && req.query.snapshotHash !== fingerprint(snapshot))
        return res.status(409).json({ error: 'review_changed' });
      return res.attachment('DPH-' + period + '.xlsx').send(vatRegister(snapshot, review, req.query.lang === 'en'));
    }
    res.json(periodSummary(snapshot, review));
  } catch {
    fail(res);
  }
});

function periodSummary(snapshot: FilingSnapshot, review: FilingReview) {
  const { period } = review;
  const bounds = periodBounds(period);
  const blockers = review.issues.filter(i => i.severity === 'blocker');
  const excluded = new Set(blockers.flatMap(i => i.documentId ? [i.direction + ':' + i.documentId] : []));
  // Some blockers (e.g. unsupported asset limits) still produce diagnostic
  // rows in a review. Never count them towards the estimated balance.
  const { rows } = excluded.size === 0 ? review : reviewFiling({
    ...snapshot,
    documents: snapshot.documents.filter(d => !excluded.has(d.direction + ':' + d.id)),
  }, period, 'DPHDP3');
  return {
    period,
    from: review.partialPeriod?.from ?? bounds.from,
    to: bounds.to,
    outputVat: rows[62].tax,
    deduction: rows[63].tax,
    payable: rows[64].tax,
    excess: rows[65].tax,
    excludedDocuments: excluded.size,
    hasFilingBlockers: blockers.some(i => !i.documentId),
    drafts: review.issues.filter(i => i.code === 'draft_excluded').length,
  };
}

function compareDocuments(before: FilingDocument[], after: FilingDocument[]) {
  const prior = new Map(before.map(d => [d.id, d]));
  const current = new Map(after.map(d => [d.id, d]));
  const documents: string[] = [];
  const removed: { id: string; number: string }[] = [];
  for (const [id, d] of prior) {
    if (!current.has(id)) {
      documents.push(id);
      removed.push({ id, number: d.number });
    }
  }
  for (const [id, d] of current) {
    if (!prior.has(id) || fingerprint(prior.get(id)) !== fingerprint(d)) documents.push(id);
  }
  return { documents, removed };
}

async function checkXml(review: FilingReview, snapshot: FilingSnapshot) {
  if (!review.applicable || review.issues.some(i => i.severity === 'blocker')) return;
  const xml = generateFilingXml(review, snapshot.profile!, todayInPrague());
  const checked = await validateFilingXml(review.type, xml);
  if (!checked.valid) review.issues.push({ severity: 'blocker', code: 'xml_invalid' });
}

interface Submission {
  id: string;
  submitted_on: string;
  profile: FilingSnapshot['profile'];
  vat_payer: boolean;
  documents: FilingDocument[];
}

// Archived submissions remain valid comparison baselines. Drafts never are.
async function comparison(db: { query: Function }, userId: string, snapshot: FilingSnapshot, review: FilingReview) {
  const previous = await db.query(
    `SELECT id, to_char(submitted_on, 'YYYY-MM-DD') AS submitted_on,
            snapshot->'profile' AS profile, snapshot->'vatPayer' AS vat_payer,
            COALESCE(calculation->'documents', snapshot->'documents') AS documents
     FROM vat_filing_versions
     WHERE user_id = $1 AND period = $2 AND filing_type = $3 AND submitted_on IS NOT NULL
     ORDER BY submitted_on DESC, submission_recorded_at DESC, id DESC LIMIT 1`,
    [userId, review.period, review.type],
  );
  const old: Submission | undefined = previous.rows[0];
  const changes = old ? {
    profile: fingerprint(old.profile) !== fingerprint(snapshot.profile) || old.vat_payer !== snapshot.vatPayer,
    ...compareDocuments(old.documents ?? [], review.documents),
  } : null;
  return {
    previousId: old?.id || null,
    previousSubmittedOn: old?.submitted_on ?? null,
    changed: changes ? changes.profile || changes.documents.length > 0 : null,
    changes,
  };
}

vatFilingRouter.get('/documents/:direction/:id/placement', async (req: AuthRequest, res) => {
  const { direction, id } = req.params;
  if ((direction !== 'issued' && direction !== 'received') || typeof id !== 'string' || !uuid(id))
    return res.status(400).json({ error: 'document_invalid' });
  try {
    const snapshot = await transaction(req.userId!, db =>
      loadFilingSnapshot(db, req.userId!, { direction, id }));
    const doc = snapshot.documents.find(d => d.id === id && d.direction === direction);
    if (!doc) return res.status(404).json({ error: 'not_found' });
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(documentPlacement(snapshot, doc));
  } catch {
    fail(res);
  }
});

vatFilingRouter.get('/period', async (req: AuthRequest, res) => {
  const period = req.query.period;
  if (typeof period !== 'string') return res.status(400).json({ error: 'filing_parameters' });
  let bounds;
  try {
    bounds = periodBounds(period);
  } catch {
    return res.status(400).json({ error: 'filing_parameters' });
  }
  try {
    const data = await transaction(req.userId!, async db => {
      const snapshot = await loadFilingSnapshot(db, req.userId!);
      const p = snapshot.profile;
      if (!p || p.status === 'nonpayer' || !validDate(p.effectiveFrom))
        return { error: 'profile_required' };
      if (bounds.to < p.effectiveFrom || bounds.quarter !== (p.frequency === 'quarterly'))
        return { error: 'filing_parameters' };
      const deadline = filingDeadline(period);
      const today = todayInPrague();
      const reviews = filingTypes.map(type => reviewFiling(snapshot, period, type));
      const [vat] = reviews;
      const snapshotHash = fingerprint(snapshot);
      const versions = await db.query(
        `SELECT id, period, filing_type, filing_mode, schema_version, created_at, ${versionState},
                snapshot_hash = $3 AS matches_snapshot
         FROM vat_filing_versions WHERE user_id = $1 AND period = $2 ORDER BY created_at DESC, id DESC`,
        [req.userId, period, snapshotHash],
      );
      const forms = [];
      const issues = new Map<string, FilingIssue & { types: FilingType[] }>();
      const ids = new Set(vat.documents.map(d => d.id));
      for (const review of reviews) {
        const { type, applicable, reason } = review;
        const prior = await comparison(db, req.userId!, snapshot, review);
        await checkXml(review, snapshot);
        // An identified person has no KH. A KH contact address is irrelevant
        // when there are no reportable transactions in the reviewed period.
        const relevant = review.issues.filter(i => i.code !== 'epo_check' &&
          (applicable || i.field !== 'email') && reason !== 'identified_no_kh');
        const blocked = relevant.some(i => i.severity === 'blocker');
        for (const issue of relevant) {
          if (issue.documentId) ids.add(issue.documentId);
          const key = JSON.stringify(issue);
          const shared = issues.get(key) ?? { ...issue, types: [] as FilingType[] };
          if (!shared.types.includes(type)) shared.types.push(type);
          issues.set(key, shared);
        }
        forms.push({
          type, applicable, blocked, ...prior,
          reason: reason === 'review_required' && !blocked ? 'no_activity' : reason,
          canReplace: !!prior.previousId && applicable && !blocked && type !== 'DPHSHV' && today <= deadline,
        });
      }
      return {
        ...periodSummary(snapshot, vat), deadline, forms, versions: versions.rows,
        ...await vatPayments(db, req.userId!, period),
        snapshotHash,
        issues: [...issues.values()],
        rows: vat.rows, statement: vat.statement, reconciliation: vat.reconciliation,
        documents: snapshot.documents.filter(d => ids.has(d.id)).map(d => {
          const ref = { id: d.id, number: d.number, direction: d.direction };
          // Only offer the shortcut on a new domestic candidate. Do not
          // overwrite a prior decision or assume receipt from the issue date.
          if (d.direction !== 'received' || d.metadata || d.currency !== 'CZK' ||
              p.status !== 'payer' || d.status === 'cancelled' || !d.sourceNumber?.trim() ||
              !validCzechVatId(d.clientVatId) || !validDate(d.deliveryDate) ||
              d.deliveryDate < bounds.from || d.deliveryDate < p.effectiveFrom ||
              d.deliveryDate > bounds.to || d.deliveryDate > today || d.tax <= 0 ||
              !d.buckets.every(b => [12, 21].includes(b.rate))) return ref;
          return { ...ref, purchase: {
            supplier: d.clientName, sourceNumber: d.sourceNumber, vatId: d.clientVatId,
            taxPoint: d.deliveryDate, receivedDate: d.receivedDate,
            ...(!d.receivedDate && { suggestedReceipt: d.issueDate }),
            tax: d.tax, total: d.total, fingerprint: d.fingerprint,
          } };
        }),
      };
    });
    if ('error' in data) return res.status(data.error === 'profile_required' ? 409 : 400).json(data);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(data);
  } catch {
    fail(res);
  }
});

vatFilingRouter.post('/review', async (req: AuthRequest, res) => {
  let params;
  try {
    params = parameters(req.body);
  } catch {
    return res.status(400).json({ error: 'filing_parameters' });
  }
  try {
    const data = await transaction(req.userId!, async (db) => {
      const snapshot = await loadFilingSnapshot(db, req.userId!);
      const review = reviewFiling(
        snapshot,
        params.period,
        params.type,
        params.mode,
      );
      await checkXml(review, snapshot);
      const prior = await comparison(db, req.userId!, snapshot, review);
      return {
        review,
        applicability: filingTypes.map((type) => {
          const r = reviewFiling(snapshot, params.period, type, 'original');
          return { type, applicable: r.applicable, reason: r.reason };
        }),
        snapshotHash: fingerprint(snapshot),
        ...prior,
      };
    });
    res.json(data);
  } catch {
    fail(res);
  }
});
const versionState = `CASE WHEN archived_at IS NOT NULL THEN 'archived'
                          WHEN submitted_on IS NOT NULL THEN 'submitted'
                          ELSE 'draft' END AS status,
                      to_char(submitted_on, 'YYYY-MM-DD') AS submitted_on, archived_at,
                      to_char(paid_on, 'YYYY-MM-DD') AS paid_on, paid_amount::float8 AS paid_amount`;

vatFilingRouter.post('/versions', async (req: AuthRequest, res) => {
  let params;
  try {
    params = parameters(req.body);
  } catch {
    return res.status(400).json({ error: 'filing_parameters' });
  }
  if (typeof req.body.snapshotHash !== 'string')
    return res.status(400).json({ error: 'review_required' });
  try {
    const saved = await transaction(req.userId!, async (db) => {
      const snapshot = await loadFilingSnapshot(db, req.userId!);
      if (fingerprint(snapshot) !== req.body.snapshotHash)
        return { status: 409, error: 'review_changed' };
      const review = reviewFiling(
        snapshot,
        params.period,
        params.type,
        params.mode,
      );
      if (
        !review.applicable ||
        review.issues.some((i) => i.severity === 'blocker')
      )
        return { status: 422, error: 'filing_blocked', review };
      // A different tab may have recorded a submission since period review.
      const prior = await db.query(
        `SELECT id FROM vat_filing_versions
         WHERE user_id = $1 AND period = $2 AND filing_type = $3 AND submitted_on IS NOT NULL
         ORDER BY submitted_on DESC, submission_recorded_at DESC, id DESC LIMIT 1`,
        [req.userId, params.period, params.type],
      );
      const previousId = prior.rows[0]?.id ?? null;
      if ((params.mode === 'replacement') !== !!previousId ||
          (req.body.previousId !== undefined && req.body.previousId !== previousId))
        return { status: 409, error: 'version_state' };
      const today = todayInPrague();
      const xml = generateFilingXml(review, snapshot.profile!, today);
      const validation = await validateFilingXml(params.type, xml);
      if (!validation.valid)
        return { status: 422, error: 'xml_invalid', validation };
      const value = await db.query(
        `INSERT INTO vat_filing_versions(user_id,period,filing_type,filing_mode,schema_version,snapshot,snapshot_hash,calculation,validation,xml)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        RETURNING id, created_at, period, filing_type, filing_mode, schema_version, ${versionState}`,
        [
          req.userId,
          params.period,
          params.type,
          params.mode,
          review.schemaVersion,
          JSON.stringify(snapshot),
          fingerprint(snapshot),
          JSON.stringify(review),
          JSON.stringify({
            issues: review.issues,
            xsd: validation,
            reconciliation: review.reconciliation,
            epoImportVerified: false,
          }),
          xml,
        ],
      );
      // Keep the draft's status separate from the HTTP response code.
      return { version: value.rows[0] };
    });
    if ('version' in saved) return res.status(201).json(saved.version);
    res.status(saved.status).json(saved);
  } catch {
    fail(res);
  }
});
vatFilingRouter.get('/versions', async (req: AuthRequest, res) => {
  try {
    const result = await query(
      `SELECT id, period, filing_type, filing_mode, schema_version, created_at, snapshot_hash, ${versionState}
       FROM vat_filing_versions WHERE user_id = $1 ORDER BY created_at DESC, id DESC`,
      [req.userId],
    );
    res.json(result.rows);
  } catch {
    fail(res);
  }
});
// Check ownership and the current state in the mutation itself so concurrent
// tabs cannot delete a submitted version or archive and submit it at once.
async function changeVersion(req: AuthRequest, res: Response, sql: string, submittedOn?: string) {
  const { id } = req.params;
  if (!uuid(id)) return res.status(404).json({ error: 'not_found' });
  try {
    const owner = [id, req.userId];
    const result = await query(sql, submittedOn ? [...owner, submittedOn] : owner);
    if (result.rows.length) {
      if (req.method === 'DELETE') return res.status(204).end();
      return res.json(result.rows[0]);
    }
    const existing = await query(
      `SELECT to_char(created_at AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD') AS created_on
       FROM vat_filing_versions WHERE id = $1 AND user_id = $2`, owner,
    );
    if (!existing.rows.length) return res.status(404).json({ error: 'not_found' });
    if (submittedOn && submittedOn < existing.rows[0].created_on)
      return res.status(400).json({ error: 'submission_date' });
    return res.status(409).json({ error: 'version_state' });
  } catch {
    fail(res);
  }
}

async function changePayment(req: AuthRequest, res: Response) {
  const { period } = req.params;
  const { versionId, paidOn, amount, confirm } = req.body ?? {};
  const undo = req.method === 'DELETE';
  if (typeof period !== 'string' || !uuid(versionId) || !Number.isSafeInteger(amount) || amount <= 0 ||
      (undo && confirm !== true)) return res.status(400).json({ error: 'payment_invalid' });
  if (!validDate(paidOn) || paidOn.startsWith('0000-') || paidOn > todayInPrague())
    return res.status(400).json({ error: 'payment_date' });
  try {
    periodBounds(period);
  } catch {
    return res.status(400).json({ error: 'filing_parameters' });
  }
  const owner = req.userId!;
  try {
    const status = await transaction(owner, async db => {
      const { payment } = await vatPayments(db, owner, period, true);
      if (!payment) return 409;
      const latest = payment.entries[0];
      if (undo) {
        if (latest?.versionId !== versionId || latest.paidOn !== paidOn || latest.amount !== amount) return 409;
      } else if (payment.versionId !== versionId || payment.remaining !== amount) return 409;
      const result = await db.query(
        `UPDATE vat_filing_versions SET paid_on = $4::date, paid_amount = $5
          WHERE id = $1 AND user_id = $2 AND period = $3 AND filing_type = 'DPHDP3'
            AND submitted_on IS NOT NULL AND paid_on IS ${undo ? 'NOT NULL' : 'NULL'}
          RETURNING id`,
        [versionId, owner, period, undo ? null : paidOn, undo ? null : payment.remaining],
      );
      return result.rows.length ? 204 : 409;
    });
    if (status === 204) return res.status(status).end();
    return res.status(409).json({ error: 'payment_changed' });
  } catch (e) {
    if ((e as { code?: string }).code === '40001') return res.status(409).json({ error: 'payment_changed' });
    fail(res);
  }
}
vatFilingRouter.put('/payments/:period', changePayment);
vatFilingRouter.delete('/payments/:period', changePayment);

vatFilingRouter.post('/versions/:id/mark-submitted', (req: AuthRequest, res) => {
  const submittedOn = req.body?.submittedOn;
  if (!validDate(submittedOn) || submittedOn > todayInPrague())
    return res.status(400).json({ error: 'submission_date' });
  return changeVersion(req, res,
    `UPDATE vat_filing_versions SET submitted_on = $3::date, submission_recorded_at = clock_timestamp()
     WHERE id = $1 AND user_id = $2 AND submitted_on IS NULL AND archived_at IS NULL
       AND $3::date >= (created_at AT TIME ZONE 'Europe/Prague')::date
     RETURNING id, ${versionState}`, submittedOn);
});

vatFilingRouter.post('/versions/:id/archive', (req: AuthRequest, res) =>
  changeVersion(req, res,
    `UPDATE vat_filing_versions SET archived_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND user_id = $2 AND archived_at IS NULL RETURNING id, ${versionState}`),
);

vatFilingRouter.post('/versions/:id/restore', (req: AuthRequest, res) =>
  changeVersion(req, res,
    `UPDATE vat_filing_versions SET archived_at = NULL
     WHERE id = $1 AND user_id = $2 AND archived_at IS NOT NULL RETURNING id, ${versionState}`),
);

vatFilingRouter.delete('/versions/:id', (req: AuthRequest, res) => {
  if (req.body?.confirm !== true) return res.status(400).json({ error: 'confirm_delete' });
  return changeVersion(req, res,
    `DELETE FROM vat_filing_versions
     WHERE id = $1 AND user_id = $2 AND submitted_on IS NULL AND archived_at IS NULL RETURNING id`);
});

vatFilingRouter.get('/versions/:id', async (req: AuthRequest, res) => {
  if (!uuid(req.params.id)) return res.status(404).json({ error: 'not_found' });
  try {
    const r = await query(
      `SELECT id, period, filing_type, filing_mode, schema_version, created_at, snapshot, calculation, validation, ${versionState}
       FROM vat_filing_versions WHERE id = $1 AND user_id = $2`,
      [req.params.id, req.userId],
    );
    if (!r.rows.length) return res.status(404).json({ error: 'not_found' });
    res.json(r.rows[0]);
  } catch {
    fail(res);
  }
});
vatFilingRouter.get('/versions/:id/xml', async (req: AuthRequest, res) => {
  if (!uuid(req.params.id)) return res.status(404).json({ error: 'not_found' });
  try {
    const r = await query(
      'SELECT xml, period, filing_type FROM vat_filing_versions WHERE id = $1 AND user_id = $2',
      [req.params.id, req.userId],
    );
    if (!r.rows.length) return res.status(404).json({ error: 'not_found' });
    res.setHeader('Cache-Control', 'private, no-store');
    res
      .type('application/xml')
      .attachment(
        `${r.rows[0].filing_type}-${r.rows[0].period}-${req.params.id}.xml`,
      )
      .send(Buffer.from(r.rows[0].xml, 'utf8'));
  } catch {
    fail(res);
  }
});
