import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatCurrency, formatDate } from '../utils/format';
import { pragueDate } from '../utils/invoiceVat';
import { periodDates, periodLabel } from '../utils/vatFilingForm';

export interface Purchase {
  sourceNumber: string;
  supplier: string;
  vatId: string;
  taxPoint: string;
  receivedDate?: string;
  suggestedReceipt?: string;
  tax: number;
  total: number;
  fingerprint: string;
}

export default function VatPurchaseDecision({ purchase, period, busy, onSave }: {
  purchase: Purchase;
  period: string;
  busy: boolean;
  onSave: (values: Record<string, unknown>) => void;
}) {
  const { t, i18n } = useTranslation('vat');
  const [receivedDate, setReceivedDate] = useState(purchase.receivedDate || purchase.suggestedReceipt || '');
  const tooLate = receivedDate && new Date(receivedDate + 'T00:00:00') > periodDates(period).to;
  return (
    <details className="mt-1 text-text">
      <summary className="cursor-pointer py-3 font-medium text-accent-link">
        {t('flow.purchase', { amount: formatCurrency(purchase.tax) })}
      </summary>
      <form className="space-y-3 rounded-xl bg-surface p-4" onSubmit={event => {
        event.preventDefault();
        const deduction = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
        if (deduction !== 'none' && (deduction !== 'full' || tooLate)) return;
        onSave({
          fingerprint: purchase.fingerprint, classification: 'domestic', documentKind: 'ordinary',
          country: 'CZ', counterpartyType: 'business', vatId: purchase.vatId, taxPoint: purchase.taxPoint,
          receivedDate, deduction, claimPeriod: deduction === 'full' ? period : '',
          deductibleTax: deduction === 'full' ? purchase.tax : 0, reference: '', reverseChargeCode: '',
          exchangeRate: 1, exchangeRateDate: '', exchangeRateSource: 'recorded',
        });
      }}>
        <div className="break-words">
          <strong>{purchase.supplier} · {purchase.vatId} · {purchase.sourceNumber}</strong>
          <p className="tabular-nums">{t('flow.purchaseTotal', {
            amount: formatCurrency(purchase.total), date: formatDate(purchase.taxPoint + 'T00:00:00'),
          })}</p>
        </div>
        <label className="label block max-w-xs">{t('fields.receivedDate')}
          <input type="date" required className="input mt-1" max={pragueDate()} value={receivedDate}
            onChange={event => setReceivedDate(event.target.value)} />
        </label>
        {purchase.suggestedReceipt && receivedDate === purchase.suggestedReceipt &&
          <p className="text-xs text-text-secondary">{t('ai.legacyReceipt')}</p>}
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-accent" required />
          <span>{t('flow.confirmPurchase')}</span>
        </label>
        {tooLate && <p className="text-sm text-danger">{t('flow.later')}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" value="full" className="btn btn-primary min-h-11" disabled={busy || !!tooLate}>
            {t('flow.full', { period: periodLabel(period, i18n.language) })}
          </button>
          <button type="submit" value="none" className="btn btn-secondary min-h-11" disabled={busy}>
            {t('options.none')}
          </button>
        </div>
      </form>
    </details>
  );
}
