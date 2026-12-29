import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleCheck, Wallet } from 'lucide-react';
import { formatCurrency, formatDate } from '../utils/format';
import { pragueDate } from '../utils/invoiceVat';

export interface PaymentEntry {
  versionId: string;
  amount: number;
  paidOn: string;
}

export interface PeriodPayment {
  versionId: string;
  submittedOn: string;
  payable: number;
  paid: number;
  remaining: number;
  entries: PaymentEntry[];
}

interface Props {
  payment: PeriodPayment;
  deadline: string;
  busy: boolean;
  onConfirm: (entry: PaymentEntry, undo: boolean) => void;
}

const date = (value: string) => formatDate(value + 'T00:00:00');

export default function VatPayment({ payment, deadline, busy, onConfirm }: Props) {
  const { t } = useTranslation('vat');
  const [editing, setEditing] = useState<'pay' | 'undo' | null>(null);
  const today = pragueDate();
  const { versionId, payable, paid, remaining, submittedOn, entries } = payment;
  const last = entries[0];
  const undo = editing === 'undo';
  const due = remaining > 0;
  const late = due && today > deadline;
  const Icon = due ? Wallet : CircleCheck;
  return (
    <section className="space-y-3 rounded-xl border border-border p-4 text-sm" aria-labelledby="vat-payment">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 id="vat-payment" className={'flex items-center gap-2 text-base font-semibold tabular-nums ' +
            (late ? 'text-danger' : due ? 'text-text' : 'text-success')}>
            <Icon className="size-5 shrink-0" aria-hidden="true" />
            {t(due ? paid ? 'payment.difference' : 'payment.due' : 'payment.settled', {
              amount: formatCurrency(remaining),
            })}
          </h3>
          <p className="text-text-secondary tabular-nums">
            {t('payment.submitted', { date: date(submittedOn), amount: formatCurrency(payable) })}
          </p>
          {due && <p className={late ? 'text-danger' : 'text-text-secondary'}>
            {t(late ? 'payment.late' : 'payment.deadline', { date: date(deadline) })}
          </p>}
        </div>
        {due && !editing && <button type="button" className="btn btn-primary min-h-11" disabled={busy}
          onClick={() => setEditing('pay')}>{t('payment.mark')}</button>}
      </div>
      {entries.map(entry => (
        <div key={entry.versionId} className="flex flex-wrap items-center justify-between gap-x-3 border-t border-hairline pt-2">
          <span className="tabular-nums">{t('payment.recorded', {
            amount: formatCurrency(entry.amount), date: date(entry.paidOn),
          })}</span>
          {entry === last && !editing && <button type="button" disabled={busy}
            className="min-h-11 text-text-secondary underline" onClick={() => setEditing('undo')}>
            {t('payment.undo')}
          </button>}
        </div>
      ))}
      {paid > payable && <p className="font-medium">{t('payment.over', { amount: formatCurrency(paid - payable) })}</p>}
      {editing && <form className="space-y-3 rounded-lg bg-surface-sunken p-3" onSubmit={event => {
        event.preventDefault();
        const paidOn = new FormData(event.currentTarget).get('paidOn');
        if (undo) onConfirm(last, true);
        else if (typeof paidOn === 'string') onConfirm({ versionId, amount: remaining, paidOn }, false);
      }}>
        <p>{undo ? t('payment.undoHint', { date: date(last.paidOn), amount: formatCurrency(last.amount) })
          : t('payment.hint', { amount: formatCurrency(remaining) })}</p>
        {!undo && <label className="label block max-w-xs">{t('payment.date')}
          <input type="date" name="paidOn" required className="input mt-1 min-w-0" max={today} defaultValue={today} />
        </label>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={'btn min-h-11 ' + (undo ? 'btn-danger' : 'btn-primary')} disabled={busy}>
            {t(undo ? 'payment.confirmUndo' : 'payment.confirm')}
          </button>
          <button type="button" className="btn btn-secondary min-h-11" disabled={busy}
            onClick={() => setEditing(null)}>{t('history.cancel')}</button>
        </div>
      </form>}
    </section>
  );
}
