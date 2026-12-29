import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { formatCurrency, formatDate } from '../utils/format';
import type { FilingDocument, FilingReview, FilingIssue, FilingType, FilingSnapshot } from '../types/vatFiling';

export type SavedDetail = { calculation: FilingReview; snapshot: FilingSnapshot };
type DocumentRef = Pick<FilingDocument, 'id' | 'number' | 'direction'>;
export function documentLinks(documents: DocumentRef[], period: string) {
  const refs = new Map(documents.map(d => [d.id, d]));
  return (id: string) => {
    const d = refs.get(id);
    return (
      <Link key={id} className="inline-flex min-h-11 items-center break-all text-accent-link underline text-sm mr-3"
        to={'/vat-filings?section=documents&document=' + encodeURIComponent(id) +
          (d ? '&direction=' + d.direction : '') + '&period=' + period + '&returnTo=overview'}>
        {d?.number || id}
      </Link>
    );
  };
}

export function ReviewIssues({ issues, documentLink, period, correction }: {
  correction?: (id: string) => ReactNode;
  issues: (FilingIssue & { types?: FilingType[] })[];
  documentLink: ReturnType<typeof documentLinks>;
  period: string;
}) {
  const { t } = useTranslation('vat');
  return (
      <ul className="space-y-2" aria-label={t('validation')}>
        {issues.map((issue, index) => (
          <li
            key={index}
            className={`rounded-lg p-3 text-sm ${issue.severity === 'blocker' ? 'bg-danger-bg text-danger' : 'bg-surface-sunken text-text-secondary'}`}
          >
            {issue.types?.length === 1 && <span className="mr-2 font-semibold">{t(issue.types[0])}</span>}
            <strong>{t(issue.severity)}: </strong>
            {t(`issues.${issue.code}`)}{' '}
            {issue.field && <span>({t(`fields.${issue.field}`)})</span>}{' '}
            {issue.documentId
              ? documentLink(issue.documentId)
              : issue.severity === 'blocker' && !['xml_invalid', 'reconciliation', 'correction_workflow', 'replacement_deadline'].includes(issue.code) && (
                  <Link className="inline-flex min-h-11 items-center underline ml-2"
                    to={'/vat-filings?section=profile&period=' + period + '&returnTo=overview'}>
                    {t('editTaxpayer')}
                  </Link>
                )}
            {issue.documentId && issue.code === 'review_document' && correction?.(issue.documentId)}
          </li>
        ))}
      </ul>
  );
}

export function ReviewDetails({ review: r, documentLink }: {
  review: Pick<FilingReview, 'period' | 'type' | 'rows' | 'statement' | 'reconciliation' | 'partialPeriod'> &
    Partial<Pick<FilingReview, 'reason' | 'issues'>>;
  documentLink: ReturnType<typeof documentLinks>;
}) {
  const { t, i18n } = useTranslation('vat');
  return (
    <div className="space-y-4">
      {r.reason && <p className="text-sm text-text-muted">{t(`reasons.${r.reason}`)}</p>}
      {r.partialPeriod && (
        <p className="text-sm font-medium tabular-nums">
          {t('partialPeriod', {
            from: formatDate(`${r.partialPeriod.from}T00:00:00`),
            to: formatDate(`${r.partialPeriod.to}T00:00:00`),
          })}
        </p>
      )}
      {r.issues && <ReviewIssues issues={r.issues} period={r.period} documentLink={documentLink} />}
      <div className="overflow-x-auto">
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr className="text-left text-text-muted">
              <th className="p-2">{t('row')}</th>
              {r.type === 'DPHDP3' ? <>
                <th className="p-2">{t('base')}</th>
                <th className="p-2">{t('tax')}</th>
              </> : <th className="p-2" colSpan={2}>{t('flow.attributes')}</th>}
              <th className="p-2">{t('documents')}</th>
            </tr>
          </thead>
          <tbody>
            {r.type === 'DPHDP3'
              ? Object.entries(r.rows).map(([n, row]) => (
                  <tr key={n} className="border-t border-border">
                    <th className="p-2 text-left">
                      {n}
                      {i18n.exists('vat:rows.' + n) && (
                        <span className="block font-normal text-text-muted">
                          {t(`rows.${n}`)}
                        </span>
                      )}
                    </th>
                    <td className="p-2 whitespace-nowrap">
                      {formatCurrency(row.base)}
                    </td>
                    <td className="p-2 whitespace-nowrap">
                      {formatCurrency(row.tax)}
                    </td>
                    <td className="p-2">{row.documents.map(documentLink)}</td>
                  </tr>
                ))
              : r.statement
                  .filter((s) =>
                    r.type === 'DPHSHV' ? s.section === 'R' : s.section !== 'R',
                  )
                  .map((row, i) => (
                    <tr key={i} className="border-t border-border">
                      <th className="p-2 text-left">{row.section}</th>
                      <td className="p-2" colSpan={2}>
                        {Object.entries(row.attributes).map(([k, v]) => (
                          <div key={k}>
                            <span className="text-text-muted">
                              {t(`attributes.${k}`, { defaultValue: k })}:{' '}
                            </span>
                            {typeof v === 'number'
                              ? new Intl.NumberFormat(
                                  i18n.language === 'cs' ? 'cs-CZ' : 'en-US',
                                  { maximumFractionDigits: 2 },
                                ).format(v)
                              : v}
                          </div>
                        ))}
                      </td>
                      <td className="p-2">{row.documents.map(documentLink)}</td>
                    </tr>
                  ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary className="cursor-pointer py-2 text-sm">
          {t('reconciliation')}
        </summary>
        <ul className="text-sm tabular-nums">
          {r.reconciliation.map((c) => (
            <li key={c.code}>
              {c.code}: {formatCurrency(c.expected)} /{' '}
              {formatCurrency(c.actual)} — {t(c.passed ? 'passed' : 'failed')}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

export function SavedReview({ savedDetail }: { savedDetail: SavedDetail }) {
  const { t } = useTranslation('vat');
  const documentLink = documentLinks(savedDetail.snapshot.documents, savedDetail.calculation.period);
  return (
    <div className="card space-y-4">
      <h2 className="font-semibold">{t('snapshot')}</h2>
      <p className="text-sm">
        {savedDetail.snapshot?.profile?.firstName}{' '}
        {savedDetail.snapshot?.profile?.lastName} ·{' '}
        {savedDetail.snapshot?.profile?.vatId}
      </p>
      <ReviewDetails review={savedDetail.calculation} documentLink={documentLink} />
      <details>
        <summary className="cursor-pointer py-2">
          {t('documents')}
        </summary>
        {savedDetail.snapshot?.documents?.map((d) => (
          <div
            key={d.id}
            className="border-t border-border py-3 text-sm"
          >
            <strong>
              {d.number} · {d.clientName}
            </strong>
            <p>
              {formatCurrency(d.total, d.currency)} ·{' '}
              {t(
                `options.${d.metadata?.classification || 'unsupported'}`,
              )}
            </p>
          </div>
        ))}
      </details>
    </div>
  );
}
