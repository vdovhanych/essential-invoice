import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api } from '../utils/api';
import { formatCurrency, formatDate } from '../utils/format';
import { roundMoney } from '../utils/money';
import { hasPayerRegistration } from '../utils/invoiceVat';
import { availableFilingPeriods, periodForDate, periodLabel } from '../utils/vatFilingForm';
import { registrationOption, type VatSuggestion } from '../utils/expenseVatSuggestion';
import type { ExpenseTaxBucket } from './ExpenseVatEditor';

type Props = {
  issueDate: string;
  receivedDate: string;
  suggestion: VatSuggestion | null;
  edit: boolean;
  confirmed: boolean;
  onConfirm: (value: boolean) => void;
  onSuggestion: (value: VatSuggestion) => void;
  currency: string;
  supplierId: string;
  supplierDic?: string | null;
  buckets: ExpenseTaxBucket[];
};

// Only currently visible fields participate. Switching back to "later" or
// opening the full review must never send a partially entered deduction.
export function readExpenseReview(values: FormData) {
  const choice = values.get('vatDecision');
  if (!choice || choice === 'later' || choice === 'advanced' || choice === 'pending') return undefined;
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
      ...(values.get('registrationClaim') && {
        registrationClaim: values.get('registrationClaim'), registrationDate: values.get('registrationDate'),
      }),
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
  const { suggestion: ai, receivedDate } = props;
  const [decision, setChoice] = useState(ai ? 'pending' : 'later');
  const [taxDate, setTaxDate] = useState<string | null>(ai ? ai.taxPoint || '' : null);
  const [share, setShare] = useState('');
  const [assetKind, setAssetKind] = useState<string>(ai?.assetKind || '');
  const [conversion, setConversion] = useState<Conversion | null>(
    ai?.exchangeRate && ai.taxPoint && ai.currency === props.currency
      ? { rate: String(ai.exchangeRate), date: ai.taxPoint, source: 'recorded' } : null,
  );
  const payer = hasPayerRegistration(user);
  if (!user || (!payer && !(ai && user.vatFilingStatus === 'identified'))) return null;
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
  const before = !!taxPoint && taxPoint < effectiveFrom;
  const special = ai && (props.edit || !payer || ai.documentKind !== 'ordinary' ||
    !['domestic', 'nonpayer_domestic'].includes(ai.classification || '') ||
    (before && ai.classification === 'nonpayer_domestic') ||
    (!!ai.supplierCountry && ai.supplierCountry !== 'CZ'));
  let choice = decision;
  if (ai && decision !== 'later' && decision !== 'advanced') {
    if (special) choice = 'advanced';
    else if (ai.classification === 'nonpayer_domestic') choice = 'nonpayer';
    else if (before && decision === 'none') choice = 'pending';
  }
  const registration = before && !!ai;
  const inline = choice !== 'later' && choice !== 'advanced';
  const taxPointField = (
    <label className="label">{t('fields.taxPoint')}
      <input name="vatTaxPoint" type="date" className="input mt-1" required={inline} min={ai ? undefined : effectiveFrom}
        value={taxPoint} onChange={e => {
          setTaxDate(e.target.value);
          setConversion(null);
          if (ai) props.onSuggestion({ ...ai, taxPoint: e.target.value || null, exchangeRate: null });
        }} />
    </label>
  );
  const registrationPeriod = effectiveFrom.slice(0, 7);
  const currentConversion = conversion?.date === taxPoint ? conversion : null;
  const rate = Number(currentConversion?.rate ?? 0);
  const claiming = choice === 'full' || choice === 'partial' || choice === 'pending';
  const foreign = props.currency === 'EUR';
  const first = taxPoint && receivedDate
    ? periodForDate(receivedDate > taxPoint ? receivedDate : taxPoint, frequency) : '';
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
      {ai && (
        <div className="space-y-3 rounded-xl bg-accent-tint p-3">
          <div>
            <h3 className="text-sm font-semibold text-accent-link">{t('ai.title')}</h3>
            <p className="mt-1 text-sm text-text-secondary">{t('ai.hint')}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 [&>label]:min-w-0">
            <label className="label">{t('fields.classification')}
              <select className="input mt-1" value={ai.classification ?? ''} onChange={event => {
                setChoice('pending');
                props.onSuggestion({ ...ai, classification: event.target.value as VatSuggestion['classification'] });
              }}>
                <option value="">{t('select')}</option>
                {['domestic', 'nonpayer_domestic', 'domestic_reverse_charge', 'eu_service', 'unsupported'].map(key =>
                  <option key={key} value={key}>{t('options.' + key)}</option>)}
              </select>
            </label>
            <label className="label">{t('fields.documentKind')}
              <select className="input mt-1" value={ai.documentKind ?? ''} onChange={event => {
                setChoice('pending');
                props.onSuggestion({ ...ai, documentKind: event.target.value as VatSuggestion['documentKind'] });
              }}>
                <option value="">{t('select')}</option>
                {['ordinary', 'advance', 'correction', 'other'].map(key =>
                  <option key={key} value={key}>{t('options.' + key)}</option>)}
              </select>
            </label>
          </div>
          {ai.supplierVatId && props.supplierDic && ai.supplierVatId !== props.supplierDic &&
            <p className="text-sm text-danger">{t('ai.supplierMismatch', { vatId: props.supplierDic })}</p>}
          {choice === 'advanced' && <p className="text-sm text-text-secondary">{[
            ai.supplierCountry, ai.supplierVatId,
            ai.assetKind && t('options.' + ai.assetKind),
          ].filter(Boolean).join(' · ')}</p>}
        </div>
      )}
      <label className="label">{t('fields.deduction')}
        <select name="vatDecision" className="input mt-1" value={choice} onChange={e => {
          setChoice(e.target.value);
          if (!ai) setConversion(null);
        }}>
          {ai && !special && ai.classification === 'domestic' &&
            <option value="pending">{t('ai.choose')}</option>}
          <option value="later">{t('expense.later')}</option>
          {!special && ai?.classification !== 'nonpayer_domestic' &&
            (registration ? ['full', 'partial'] : ['full', 'partial', 'none']).map(k => <option key={k} value={k}>{t('options.' + k)}</option>)}
          {(!ai || (!special && ai.classification === 'nonpayer_domestic')) &&
            <option value="nonpayer">{t('expense.nonpayer')}</option>}
          <option value="advanced">{t('expense.advanced')}</option>
        </select>
      </label>
      <p className="text-sm text-text-muted">{t(choice === 'advanced' ? 'expense.advancedHint' : 'expense.hint')}</p>
      {ai && !inline && taxPointField}
      {inline && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 [&>label]:min-w-0">
            {taxPointField}
            {choice !== 'nonpayer' && <label className="label">{t('expense.supplierVatId')}
              <input key={props.supplierId} className="input mt-1" name="supplierVatId" maxLength={150}
                defaultValue={ai?.supplierVatId || props.supplierDic || ''} placeholder="CZ…"
                onChange={e => ai && props.onSuggestion({ ...ai, supplierVatId: e.target.value })} />
            </label>}
            {claiming && registration && <>
              <input type="hidden" name="registrationDate" value={effectiveFrom} />
              <input type="hidden" name="claimPeriod" value={registrationPeriod} />
              <label className="label">{t('fields.registrationClaim', { date: formatDate(effectiveFrom + 'T00:00:00') })}
                <select className="input mt-1" name="registrationClaim" required key={taxPoint}
                  defaultValue={registrationOption(taxPoint, effectiveFrom)}>
                  <option value="">{t('select')}</option>
                  <option value="property">{t('options.property')}</option>
                  <option value="investment">{t('options.investment')}</option>
                </select>
              </label>
            </>}
            {claiming && !registration && <label className="label">{t('fields.claimPeriod')}
              <select key={first + choice} className="input mt-1" name="claimPeriod" required>
                {!first && <option value="">{t('ai.needDates')}</option>}
                {first && periods.map(p => <option key={p} value={p}>{periodLabel(p, i18n.language)}</option>)}
              </select>
            </label>}
            {choice === 'partial' && <label className="label">{t('fields.businessPercent')}
              <input name="businessPercent" type="number" min="1" max="99" step="1" required
                className="input mt-1 tabular-nums" value={share} onChange={e => setShare(e.target.value)} />
            </label>}
            {foreign && choice !== 'nonpayer' &&
              <ExchangeRate key={taxPoint + choice} date={taxPoint} conversion={currentConversion} onChange={value => { setConversion(value); props.onConfirm(false); }} />}
            {claiming && <label className="label">{t('fields.assetKind')}
              <select className="input mt-1" name="assetKind" value={assetKind} onChange={e => setAssetKind(e.target.value)}>
                <option value="">{t('options.noAsset')}</option>
                {['movable', 'car', 'immovable'].map(k => <option key={k} value={k}>{t('options.' + k)}</option>)}
              </select>
            </label>}
            {claiming && assetKind && <label className="label">{t('fields.assetUseDate')}
              <input className="input mt-1" type="date" name="assetUseDate" required min={taxPoint} defaultValue={ai?.assetUseDate || ''} />
            </label>}
          </div>
          {choice === 'nonpayer' && <p className="text-sm text-text-muted">{t('expense.nonpayerHint')}</p>}
          {registration && <p className="rounded-xl bg-surface-sunken p-3 text-sm text-text-secondary">
            {t('registrationHint', { period: registrationPeriod })}
          </p>}
          {((before && !ai) || (claiming && !registration && !periods.length)) &&
            <p role="alert" className="text-sm text-danger">{t('expense.useWorkspace')}</p>}
          {claiming && choice !== 'pending' && !registration && percent > 0 && percent <= 100 && (!foreign || rate > 0) && (
            <p className="flex flex-wrap justify-between gap-2 rounded-xl bg-accent-tint p-3 text-sm text-text" aria-live="polite">
              {t('expense.estimate')} <strong className="tabular-nums text-accent">{formatCurrency(estimate)}</strong>
            </p>
          )}
          {ai && <label className="flex items-start gap-2 text-sm">
            <input name="aiConfirmed" type="checkbox" className="mt-0.5 size-4 shrink-0 accent-accent" required
              checked={props.confirmed} disabled={choice === 'pending'}
              onChange={event => props.onConfirm(event.target.checked)} />
            {t(registration ? 'ai.confirmRegistration' : 'ai.confirm')}
          </label>}
        </>
      )}
    </section>
  );
}
