import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api } from '../utils/api';
import { showVatNavigation } from '../utils/invoiceVat';
import { periodLabel } from '../utils/vatFilingForm';

interface Result {
  status: 'setup' | 'draft' | 'review' | 'outside' | 'included' | 'unsupported' | 'failed';
  placements: { period: string; rows: string[]; control: string[]; eu: string[] }[];
}

export default function VatPlacement({ direction, id }: { direction: 'issued' | 'received'; id: string }) {
  const { user } = useAuth();
  const { t, i18n } = useTranslation('vat');
  const [result, setResult] = useState<Result | null>(null);
  const visible = showVatNavigation(user);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    setResult(null);
    api.get('/vat-filings/documents/' + direction + '/' + id + '/placement')
      .then(data => { if (active) setResult(data); })
      .catch(() => { if (active) setResult({ status: 'failed', placements: [] }); });
    return () => { active = false; };
  }, [direction, id, visible]);
  if (!visible) return null;
  const setup = result?.status === 'setup';
  return (
    <section className="card space-y-3" aria-labelledby="vat-placement">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="vat-placement" className="text-[15px] font-semibold">{t('placement.title')}</h2>
        <Link className="inline-flex min-h-11 items-center text-sm text-accent-link underline"
          to={setup ? '/vat-filings?section=profile'
            : '/vat-filings?section=documents&direction=' + direction + '&document=' + id}>
          {t(setup ? 'dashboard.setup' : 'placement.edit')}
        </Link>
      </div>
      {!result ? <p role="status">{t('loading')}</p> : result.status !== 'included' ?
        <p className="text-sm text-text-secondary">{t('placement.' + result.status)}</p> :
        result.placements.map(item => (
          <div className="border-t border-border text-sm" key={item.period}>
            <Link className="inline-flex min-h-11 items-center font-medium text-accent-link underline"
              to={'/vat-filings?section=overview&period=' + item.period}>{periodLabel(item.period, i18n.language)}</Link>
            <dl className="space-y-2">
              {([
                ['DPHDP3', item.rows, 'rows'],
                ['DPHKH1', item.control, 'sections'],
                ['DPHSHV', item.eu, 'codes'],
              ] as const).map(([type, values, label]) => (
                <div key={type} className="flex flex-wrap justify-between gap-x-3">
                  <dt className="text-text-secondary">{t(type)}</dt>
                  <dd className="font-medium tabular-nums">
                    {values.length ? t('placement.' + label, { values: values.join(', ') }) : t('placement.omitted')}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
    </section>
  );
}
