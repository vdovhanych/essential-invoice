import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api } from '../utils/api';
import { formatCurrency } from '../utils/format';
import { roundMoney } from '../utils/money';
import { availableFilingPeriods, periodForDate, periodLabel } from '../utils/vatFilingForm';
import type { ExpenseTaxBucket } from './ExpenseVatEditor';

type Props = {
  issueDate: string;
  currency: string;
  supplierId: string;
  supplierDic?: string | null;
  buckets: ExpenseTaxBucket[];
};

// Only currently visible fields participate. Switching back to "later" or
// opening the full review must never send a partially entered deduction.
export function readExpenseReview(values: FormData) {
  const choice = values.get('vatDecision');
  if (!choice || choice === 'later' || choice === 'advanced') return undefined;
  const nonpayer = choice === 'nonpayer';
  const deliveryDate = values.get('vatTaxPoint');
  return {
    deliveryDate,
    vatReview: {
      classification: nonpayer ? 'nonpayer_domestic' : 'domestic',
      deduction: nonpayer ? 'none' : choice,
      vatId: values.get('supplierVatId') || '',
      receivedDate: values.get('receivedDate'),
      claimPeriod: values.get('claimPeriod') || '',
      ...(choice === 'partial' && { businessPercent: Number(values.get('businessPercent')) }),
      ...(values.get('assetKind') && { assetKind: values.get('assetKind'), assetUseDate: values.get('assetUseDate') }),
      ...(values.has('vatExchangeRate') && {
        exchangeRate: Number(values.get('vatExchangeRate')), exchangeRateDate: deliveryDate,
        exchangeRateSource: values.get('vatRateSource'),
      }),
    },
  };
}

type Conversion = { date: string; rate: string; source: 'recorded' | 'cnb' };

function ExchangeRate({ date, conversion, onChange }: {
  date: string; conversion: Conversion | null; onChange: (value: Conversion) => void;
}) {
  const { t } = useTranslation('vat');
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function fetchRate() {
    setFailed(false);
    setBusy(true);
    try {
      const result = await api.get('/vat-filings/exchange-rate?date=' + date);
      if (!result?.rate) throw new Error();
      // A new tax date remounts this field. Ignore the previous request.
      if (inputRef.current) onChange({ date, rate: String(result.rate), source: 'cnb' });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <input type="hidden" name="vatRateSource" value={conversion?.source ?? 'recorded'} />
      <label className="label">{t('fields.exchangeRate')}
        <input ref={inputRef} type="number" step="0.0001" min="0.0001" required name="vatExchangeRate"
          value={conversion?.rate ?? ''} readOnly={busy} className="input mt-1 tabular-nums" onChange={e => {
            onChange({ date, rate: e.target.value, source: 'recorded' });
            setFailed(false);
          }} />
      </label>
      <button type="button" className="btn btn-secondary" disabled={!date || busy} onClick={fetchRate}>
        {t(busy ? 'loading' : 'expense.fetchRate')}
      </button>
      {failed && <p role="alert" className="text-sm text-danger">{t('expense.rateError')}</p>}
    </div>
  );
}

export default function ExpenseDeduction(props: Props) {
  const { user } = useAuth();
  const { t, i18n } = useTranslation('vat');
  const [choice, setChoice] = useState('later');
  const [taxDate, setTaxDate] = useState<string | null>(null);
  const [receivedDate, setReceivedDate] = useState('');
  const [share, setShare] = useState('');
  const [assetKind, setAssetKind] = useState('');
  const [conversion, setConversion] = useState<Conversion | null>(null);
  if (!user?.vatPayer && user?.vatFilingStatus !== 'payer') return null;
  const frequency = user.vatFilingFrequency;
  const effectiveFrom = user.vatFilingEffectiveFrom;
  if (!effectiveFrom || !frequency) return (
    <div className="card">
      <h2 className="font-semibold text-text">{t('expense.title')}</h2>
      <Link to="/vat-filings?section=profile" className="inline-flex min-h-11 items-center text-sm text-accent-link underline">
        {t('dashboard.setup')}
      </Link>
    </div>
  );

  const taxPoint = taxDate ?? props.issueDate;
  const currentConversion = conversion?.date === taxPoint ? conversion : null;
  const rate = Number(currentConversion?.rate ?? 0);
  const claiming = choice === 'full' || choice === 'partial';
  const foreign = props.currency === 'EUR';
  const first = periodForDate(receivedDate > taxPoint ? receivedDate : taxPoint, frequency);
  const periods = availableFilingPeriods({ effectiveFrom, frequency }).filter(p =>
    p >= first && (choice !== 'partial' || p.slice(0, 4) === first.slice(0, 4)));
  const percent = choice === 'partial' ? Number(share) : 100;
  // Match the server's per-rate rounding in haléře for the live preview.
  const cents = new Map<number, number>();
  for (const b of props.buckets) {
    const tax = Math.round(roundMoney(b.tax * (foreign ? rate : 1)) * 100);
    cents.set(b.rate, (cents.get(b.rate) ?? 0) + tax);
  }
  const estimate = [...cents.values()].reduce((s, n) => s + Math.round(n * percent / 100), 0) / 100;
  return (
    <section className="card space-y-4" aria-labelledby="expense-vat-title">
      <h2 id="expense-vat-title" className="text-[15px] font-semibold text-text">{t('expense.title')}</h2>
      <label className="label">{t('fields.deduction')}
        <select name="vatDecision" className="input mt-1" value={choice} onChange={e => {
          setChoice(e.target.value);
          setConversion(null);
        }}>
          <option value="later">{t('expense.later')}</option>
          {['full', 'partial', 'none'].map(k => <option key={k} value={k}>{t('options.' + k)}</option>)}
          <option value="nonpayer">{t('expense.nonpayer')}</option>
          <option value="advanced">{t('expense.advanced')}</option>
        </select>
      </label>
      <p className="text-sm text-text-muted">{t(choice === 'advanced' ? 'expense.advancedHint' : 'expense.hint')}</p>
      {choice !== 'later' && choice !== 'advanced' && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 [&>label]:min-w-0">
            <label className="label">{t('fields.taxPoint')}
              <input name="vatTaxPoint" type="date" className="input mt-1" required min={effectiveFrom}
                value={taxPoint} onChange={e => { setTaxDate(e.target.value); setConversion(null); }} />
            </label>
            <label className="label">{t('fields.receivedDate')}
              <input name="receivedDate" type="date" className="input mt-1" required
                value={receivedDate} onChange={e => setReceivedDate(e.target.value)} />
            </label>
            {choice !== 'nonpayer' && <label className="label">{t('expense.supplierVatId')}
              <input key={props.supplierId} className="input mt-1" name="supplierVatId" maxLength={150}
                defaultValue={props.supplierDic ?? ''} placeholder="CZ…" />
            </label>}
            {claiming && <label className="label">{t('fields.claimPeriod')}
              <select key={first + choice} className="input mt-1" name="claimPeriod" required>
                {periods.map(p => <option key={p} value={p}>{periodLabel(p, i18n.language)}</option>)}
              </select>
            </label>}
            {choice === 'partial' && <label className="label">{t('fields.businessPercent')}
              <input name="businessPercent" type="number" min="1" max="99" step="1" required
                className="input mt-1 tabular-nums" value={share} onChange={e => setShare(e.target.value)} />
            </label>}
            {foreign && choice !== 'nonpayer' &&
              <ExchangeRate key={taxPoint + choice} date={taxPoint} conversion={currentConversion} onChange={setConversion} />}
            {claiming && <label className="label">{t('fields.assetKind')}
              <select className="input mt-1" name="assetKind" value={assetKind} onChange={e => setAssetKind(e.target.value)}>
                <option value="">{t('options.noAsset')}</option>
                {['movable', 'car', 'immovable'].map(k => <option key={k} value={k}>{t('options.' + k)}</option>)}
              </select>
            </label>}
            {claiming && assetKind && <label className="label">{t('fields.assetUseDate')}
              <input className="input mt-1" type="date" name="assetUseDate" required min={taxPoint} />
            </label>}
          </div>
          {choice === 'nonpayer' && <p className="text-sm text-text-muted">{t('expense.nonpayerHint')}</p>}
          {(taxPoint < effectiveFrom || (claiming && !periods.length)) &&
            <p role="alert" className="text-sm text-danger">{t('expense.useWorkspace')}</p>}
          {claiming && percent > 0 && percent <= 100 && (!foreign || rate > 0) && (
            <p className="flex flex-wrap justify-between gap-2 rounded-xl bg-accent-tint p-3 text-sm text-text" aria-live="polite">
              {t('expense.estimate')} <strong className="tabular-nums text-accent">{formatCurrency(estimate)}</strong>
            </p>
          )}
        </>
      )}
    </section>
  );
}
