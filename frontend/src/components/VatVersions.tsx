import { api } from '../utils/api';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatCurrency, formatDate, formatDateTime } from '../utils/format';
import { pragueDate } from '../utils/invoiceVat';

export interface VatVersion {
  id: string;
  period: string;
  filing_type: string;
  filing_mode: string;
  schema_version: string;
  created_at: string;
  submitted_on: string | null;
  matches_snapshot?: boolean;
  paid_on?: string | null;
  paid_amount?: number | null;
  status: 'draft' | 'submitted' | 'archived';
}

export type VersionAction = 'mark-submitted' | 'delete' | 'archive' | 'restore';
export function updateVersion(version: VatVersion, op: VersionAction, submittedOn?: string) {
  const url = '/vat-filings/versions/' + version.id;
  return op === 'delete'
    ? api.delete(url, { confirm: true })
    : api.post(url + '/' + op, submittedOn ? { submittedOn } : {});
}

type Confirmation = { version: VatVersion; action: 'mark-submitted' | 'delete' };
interface Props {
  versions: VatVersion[];
  busy: boolean;
  onReview?: () => void;
  onInspect: (version: VatVersion) => void;
  onDownload: (version: VatVersion) => void;
  onClearDetail: () => void;
  onChange: (version: VatVersion, action: VersionAction, submittedOn?: string) => void;
}

function VersionDialog({ confirmation, onCancel, onChange }: {
  confirmation: Confirmation;
  onCancel: () => void;
  onChange: Props['onChange'];
}) {
  const { t } = useTranslation('vat');
  const dialog = useRef<HTMLDialogElement>(null);
  const { version, action } = confirmation;
  const deleting = action === 'delete';
  const today = pragueDate();
  const created = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date(version.created_at));

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog ref={dialog} onCancel={onCancel} aria-labelledby="vat-action-title" aria-describedby="vat-action-hint"
      className="card m-auto w-[min(28rem,calc(100%-2rem))] text-text backdrop:bg-text/40">
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        const date = new FormData(event.currentTarget).get('submittedOn');
        onChange(version, action, typeof date === 'string' ? date : undefined);
      }}>
        <h2 id="vat-action-title" className="text-lg font-semibold">
          {t(deleting ? 'history.deleteTitle' : 'history.mark')}
        </h2>
        <div className="rounded-xl bg-surface-sunken p-3 text-sm">
          <strong>{t(version.filing_type)} · {version.period}</strong>
          <p className="text-text-muted">{t(version.filing_mode)} · {formatDateTime(version.created_at)}</p>
        </div>
        <p id="vat-action-hint" className="text-sm text-text-secondary">
          {t(deleting ? 'history.deleteHint' : 'history.markHint')}
        </p>
        {!deleting && (
          <label className="label">
            {t('history.date')}
            <input name="submittedOn" type="date" className="input mt-1" required min={created} max={today} defaultValue={today} />
          </label>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn btn-secondary min-h-11" onClick={onCancel}>{t('history.cancel')}</button>
          <button type="submit" className={'btn min-h-11 ' + (deleting ? 'btn-danger' : 'btn-primary')}>
            {t(deleting ? 'history.confirmDelete' : 'history.confirmMark')}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export default function VatVersions({ versions, busy, onReview, onInspect, onDownload, onClearDetail, onChange }: Props) {
  const { t } = useTranslation('vat');
  const [archived, setArchived] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const visible = versions.filter(v => (v.status === 'archived') === archived);
  const archiveCount = versions.filter(v => v.status === 'archived').length;
  return (
    <>
      <p className="text-sm text-text-muted">{t('historyHint')}</p>
      <div className="inline-flex rounded-xl bg-surface-sunken p-1" role="group" aria-label={t('versions')}>
        {[false, true].map(isArchive => (
          <button key={String(isArchive)} type="button" aria-pressed={archived === isArchive} disabled={busy}
            className={'btn min-h-11 ' + (archived === isArchive ? 'bg-surface text-accent-link shadow-sm' : 'text-text-secondary')}
            onClick={() => {
              setArchived(isArchive);
              onClearDetail();
            }}>
            {t(isArchive ? 'history.archiveTab' : 'history.active')} ({isArchive ? archiveCount : versions.length - archiveCount})
          </button>
        ))}
      </div>
      {!visible.length && (
        <div className="card text-sm text-text-muted">
          {t(archived ? 'history.emptyArchive' : versions.length ? 'history.emptyActive' : 'noVersions')}{' '}
          {!archived && onReview && <button className="min-h-11 text-accent-link underline" disabled={busy} onClick={onReview}>
            {t('overview')}
          </button>}
        </div>
      )}
      {visible.map(v => (
        <article key={v.id} className="card space-y-3" aria-labelledby={'version-' + v.id}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 id={'version-' + v.id} className="flex flex-wrap items-center gap-2 font-semibold text-text">
                {t(v.filing_type)} · {v.period}
                <span className={'badge ' + (v.status === 'submitted' ? 'badge-paid' : 'badge-draft')}>
                  {t('history.' + v.status)}
                </span>
              </h2>
              <p className="mt-1 text-xs text-text-muted">
                {formatDateTime(v.created_at)} · {t(v.filing_mode)} · {v.schema_version}
              </p>
              {v.submitted_on && <p className="mt-1 text-sm text-text-secondary">
                {t('history.submittedOn', { date: formatDate(v.submitted_on + 'T00:00:00') })}
              </p>}
              {v.paid_on && v.paid_amount != null && <p className="mt-1 text-sm text-success tabular-nums">
                {t('payment.recorded', { amount: formatCurrency(v.paid_amount), date: formatDate(v.paid_on + 'T00:00:00') })}
              </p>}
              {v.status === 'draft' && v.matches_snapshot === false &&
                <p className="mt-1 text-sm text-danger">{t('flow.olderDraft')}</p>}
              {archived && !v.submitted_on && <p className="mt-1 text-sm text-text-secondary">{t('history.draft')}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-secondary min-h-11" disabled={busy} onClick={() => onInspect(v)}>{t('inspect')}</button>
              <button className="btn btn-secondary min-h-11" disabled={busy} onClick={() => onDownload(v)}>{t('download')}</button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-3">
            {v.status === 'draft' && (
              <button className="btn btn-primary min-h-11" disabled={busy}
                onClick={() => setConfirmation({ version: v, action: 'mark-submitted' })}>{t('history.mark')}</button>
            )}
            <button className="btn min-h-11 text-text-secondary hover:bg-row-hover" disabled={busy}
              onClick={() => onChange(v, archived ? 'restore' : 'archive')}>
              {t(archived ? 'history.restore' : 'history.archive')}
            </button>
            {v.status === 'draft' && (
              <button className="btn min-h-11 text-danger hover:bg-danger-bg sm:ml-auto" disabled={busy}
                onClick={() => setConfirmation({ version: v, action: 'delete' })}>{t('history.delete')}</button>
            )}
          </div>
        </article>
      ))}
      {confirmation && (
        <VersionDialog confirmation={confirmation} onCancel={() => setConfirmation(null)}
          onChange={(v, op, date) => {
            setConfirmation(null);
            onChange(v, op, date);
          }} />
      )}
    </>
  );
}
