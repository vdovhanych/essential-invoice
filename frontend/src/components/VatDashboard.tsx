import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { api } from '../utils/api';
import { formatCurrency, formatDate } from '../utils/format';
import { pragueDate } from '../utils/invoiceVat';
import { availableFilingPeriods, periodForDate, periodLabel } from '../utils/vatFilingForm';

interface Summary {
  period: string;
  from: string;
  to: string;
  outputVat: number;
  deduction: number;
  payable: number;
  excess: number;
  excludedDocuments: number;
  hasFilingBlockers: boolean;
  drafts: number;
}

export default function VatDashboard() {
  const { user } = useAuth();
  const { t } = useTranslation('vat');
  if (!user?.vatPayer && user?.vatFilingStatus !== 'payer' && user?.vatFilingStatus !== 'identified') return null;
  const frequency = user.vatFilingFrequency;
  const effectiveFrom = user.vatFilingEffectiveFrom;
  const periods = frequency && effectiveFrom ? availableFilingPeriods({ frequency, effectiveFrom }) : [];
  if (!frequency || !periods.length) return (
    <section className="card flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-semibold text-text">{t('dashboard.title')}</h2>
      <Link to="/vat-filings?section=profile" className="btn btn-secondary">{t('dashboard.setup')}</Link>
    </section>
  );
  const current = periodForDate(pragueDate(), frequency);
  const initial = periods.find(p => p >= current) ?? periods[periods.length - 1];
  return <VatBalance key={[user.id, frequency, effectiveFrom].join('-')} periods={periods} initial={initial} />;
}

function VatBalance({ periods, initial }: { periods: string[]; initial: string }) {
  const { t, i18n } = useTranslation('vat');
  const [period, setPeriod] = useState(initial);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<Summary | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setFailed(false);
    setResult(null);
    api.get('/vat-filings/summary?period=' + period)
      .then(data => { if (active) setResult(data); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [period, retry]);
  const data = result?.period === period ? result : null;
  const partial = data && (data.excludedDocuments > 0 || data.hasFilingBlockers);
  return (
    <section className="card space-y-4" aria-labelledby="vat-dashboard-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="vat-dashboard-title" className="font-semibold text-text">{t('dashboard.title')}</h2>
        <select className="input min-h-11 w-auto max-w-full" value={period} aria-label={t('period')}
          onChange={event => setPeriod(event.target.value)}>
          {periods.map(p => <option key={p} value={p}>{periodLabel(p, i18n.language)}</option>)}
        </select>
      </div>
      <div aria-live="polite">
        {failed ? (
          <div className="flex flex-wrap items-center gap-3 text-sm text-danger">
            {t('dashboard.error')}
            <button type="button" className="btn btn-secondary" onClick={() => setRetry(n => n + 1)}>{t('reload')}</button>
          </div>
        ) : !data ? <p className="text-sm text-text-muted">{t('loading')}</p> : (
          <>
            <dl className="grid gap-3 sm:grid-cols-3">
              {[
                { label: 'rows.62', value: data.outputVat },
                { label: 'rows.63', value: data.deduction },
                { label: data.excess > 0 ? 'dashboard.excess' : 'dashboard.payable', value: data.excess || data.payable },
              ].map(({ label, value }, i) => (
                <div key={label} className="flex flex-wrap items-baseline justify-between gap-1 sm:block">
                  <dt className="text-sm text-text-muted">{t(label)}</dt>
                  <dd className={'text-lg font-semibold tabular-nums sm:mt-1 [overflow-wrap:anywhere] ' + (i === 2 ? 'text-accent' : 'text-text')}>
                    {formatCurrency(value)}
                  </dd>
                </div>
              ))}
            </dl>
            {partial && (
              <div className="mt-3 rounded-xl bg-accent-tint px-3 py-2 text-sm text-text">
                <strong>{t('dashboard.incomplete')}</strong>{' '}
                {data.excludedDocuments > 0 && t('dashboard.excluded', { count: data.excludedDocuments })}{' '}
                {data.hasFilingBlockers && t('dashboard.blocked')}
              </div>
            )}
            <p className="mt-3 text-xs text-text-muted">
              {t('dashboard.scope', {
                from: formatDate(data.from + 'T00:00:00'), to: formatDate(data.to + 'T00:00:00'),
              })}{' '}
              {data.drafts > 0 && t('dashboard.drafts', { count: data.drafts })}
            </p>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3">
        <Link className="inline-flex min-h-11 items-center text-sm font-medium text-accent-link hover:underline"
          to={'/vat-filings?section=review&period=' + period}>{t('dashboard.review')}</Link>
        <Link className="btn btn-secondary" to="/expenses/new">{t('dashboard.newExpense')}</Link>
      </div>
    </section>
  );
}
