import { periodBounds, reviewFiling, supportedPeriods, validDate } from './vatFiling';
import type { FilingDocument, FilingReview, FilingSnapshot } from './vatFilingTypes';

// Report source rows, not their subtotals. Identified persons may have an
// internal A2 for reconciliation but never file a control statement.
export function placementInPeriod(review: FilingReview, id: string, payer: boolean) {
  const rows = Object.entries(review.rows)
    .filter(([n, row]) => !['46', '62', '63', '64', '65'].includes(n) && row.documents.includes(id))
    .map(([n]) => n);
  const statement = review.statement.filter(row => row.documents.includes(id));
  return {
    period: review.period,
    rows,
    control: payer ? statement.filter(r => r.section !== 'R').map(r => r.section) : [],
    eu: statement.filter(r => r.section === 'R').map(r => String(r.attributes.k_pln_eu)),
  };
}

export function documentPlacement(snapshot: FilingSnapshot, doc: FilingDocument) {
  const p = snapshot.profile;
  const m = doc.metadata;
  const empty = { placements: [] };
  if (!p || p.status === 'nonpayer' || !validDate(p.effectiveFrom))
    return { ...empty, status: 'setup' };
  if (doc.direction === 'issued' && doc.status === 'draft')
    return { ...empty, status: 'draft' };
  if (!m || m.reviewedFingerprint !== doc.fingerprint || !validDate(m.taxPoint))
    return { ...empty, status: 'review' };
  const periods = new Set<string>();
  function addDate(date?: string) {
    if (!validDate(date) || date < supportedPeriods.from || date > supportedPeriods.to) return;
    periods.add(p?.frequency === 'quarterly'
      ? date.slice(0, 4) + '-Q' + Math.ceil(Number(date.slice(5, 7)) / 3)
      : date.slice(0, 7));
  }
  addDate(m.taxPoint < p.effectiveFrom ? p.effectiveFrom : m.taxPoint);
  if (m.claimPeriod) {
    try {
      periodBounds(m.claimPeriod);
    } catch {
      return { ...empty, status: 'review' };
    }
    periods.add(m.claimPeriod);
  }
  if (m.assetUseDate && m.assetUseDate >= p.effectiveFrom) addDate(m.assetUseDate);
  if (!periods.size || (m.assetUseDate && m.assetUseDate > supportedPeriods.to))
    return { ...empty, status: 'unsupported' };
  const placements = [];
  for (const period of [...periods].sort()) {
    const review = reviewFiling({ ...snapshot, documents: [doc] }, period, 'DPHDP3');
    if (review.issues.some(i => i.severity === 'blocker' || i.code === 'registration_candidate'))
      return { ...empty, status: 'review' };
    const placement = placementInPeriod(review, doc.id, p.status === 'payer');
    if (placement.rows.length || placement.control.length || placement.eu.length)
      placements.push(placement);
  }
  return { status: placements.length ? 'included' : 'outside', placements };
}
