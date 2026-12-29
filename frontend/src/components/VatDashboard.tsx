import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CalendarDays, ChevronDown, FileText, Globe, Info, ListChecks, Sheet } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../utils/api';
import { formatCurrency, formatDate } from '../utils/format';
import { pragueDate } from '../utils/invoiceVat';
import { availableFilingPeriods, periodDates, periodLabel } from '../utils/vatFilingForm';
import type { FilingDocument, FilingIssue, FilingProfile, FilingReview, FilingType } from '../types/vatFiling';
import VatPurchaseDecision, { type Purchase } from './VatPurchaseDecision';
import VatPayment, { type PeriodPayment } from './VatPayment';
import VatPeriodPicker from './VatPeriodPicker';
import VatVersions, { updateVersion, type VatVersion } from './VatVersions';
import { documentLinks, ReviewDetails, ReviewIssues, SavedReview, type SavedDetail } from './VatReview';

interface FormState {
  type: FilingType;
  applicable: boolean;
  reason: string;
  blocked: boolean;
  canReplace: boolean;
  previousId: string | null;
  previousSubmittedOn: string | null;
  changed: boolean | null;
  changes: { profile: boolean; documents: string[]; removed: { id: string; number: string }[] } | null;
}

interface PeriodData extends Pick<FilingReview, 'period' | 'rows' | 'statement' | 'reconciliation'> {
  from: string;
  to: string;
  deadline: string;
  outputVat: number;
  deduction: number;
  payable: number;
  excess: number;
  excludedDocuments: number;
  hasFilingBlockers: boolean;
  drafts: number;
  forms: FormState[];
  issues: (FilingIssue & { types: FilingType[] })[];
  documents: (Pick<FilingDocument, 'id' | 'number' | 'direction'> & { purchase?: Purchase })[];
  payment: PeriodPayment | null;
  outstanding: { period: string; remaining: number; deadline: string }[];
  versions: VatVersion[];
  snapshotHash: string;
}

interface Props {
  period: string;
  currentIfFiled?: string;
  profile: Pick<FilingProfile, 'frequency' | 'effectiveFrom' | 'status'>;
  onPeriodChange: (value: string) => void;
}

const icons = { DPHDP3: FileText, DPHKH1: ListChecks, DPHSHV: Globe };
const endpoint = '/vat-filings';
const dateLabel = (date: string) => formatDate(date + 'T00:00:00');

function Balance({ data }: { data: PeriodData }) {
  const { t } = useTranslation('vat');
  return (
    <div>
      <dl className="grid gap-2 sm:grid-cols-3 sm:gap-3">
        {[
          { label: 'rows.62', value: data.outputVat },
          { label: 'rows.63', value: data.deduction },
          { label: data.excess > 0 ? 'dashboard.excess' : 'dashboard.payable', value: data.excess || data.payable },
        ].map(({ label, value }, i) => (
          <div key={label} className={'flex min-w-0 flex-wrap items-baseline justify-between gap-1 rounded-xl p-3 sm:block sm:p-4 ' +
            (i === 2 ? 'bg-accent-tint' : 'bg-surface-sunken')}>
            <dt className="text-sm text-text-muted">{t(label)}</dt>
            <dd className={'text-lg font-semibold tabular-nums sm:mt-2 lg:text-xl [overflow-wrap:anywhere] ' +
              (i === 2 ? 'text-accent-link' : 'text-text')}>{formatCurrency(value)}</dd>
          </div>
        ))}
      </dl>
      {(data.excludedDocuments > 0 || data.hasFilingBlockers) && (
        <p className="mt-3 text-sm text-danger">
          <strong>{t('dashboard.incomplete')}</strong>{' '}
          {data.excludedDocuments > 0 && t('dashboard.excluded', { count: data.excludedDocuments })}{' '}
          {data.hasFilingBlockers && t('dashboard.blocked')}
        </p>
      )}
      <p className="mt-2 text-xs text-text-secondary">
        {t('dashboard.scope', { from: dateLabel(data.from), to: dateLabel(data.to) })}{' '}
        {data.drafts > 0 && t('dashboard.drafts', { count: data.drafts })}
      </p>
    </div>
  );
}

function explanation(form: FormState, data: PeriodData, identified: boolean) {
  if (form.reason === 'identified_no_kh') return 'reasons.identified_no_kh';
  if (form.blocked && !form.applicable) return 'reasons.review_required';
  if (form.type === 'DPHDP3') {
    if (identified) return form.applicable ? 'flow.identifiedDue' : 'flow.identifiedNone';
    return 'flow.returnReason';
  }
  if (form.type === 'DPHSHV') return form.applicable ? 'flow.euDue' : 'flow.euNone';
  if (!form.applicable) return 'flow.controlNone';
  const sections = new Set(data.statement.map(s => s.section));
  const sales = ['A1', 'A4', 'A5'].some(k => sections.has(k));
  const purchases = ['B2', 'B3'].some(k => sections.has(k));
  if (sections.has('A2') || sections.has('B1')) return 'flow.selfAssessed';
  return sales && purchases ? 'flow.both' : sales ? 'flow.sales' : 'flow.purchases';
}

export default function VatDashboard({ period, profile, onPeriodChange, currentIfFiled }: Props) {
  const { t, i18n } = useTranslation('vat');
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<PeriodData | null>(null);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState<FilingType | null>(null);
  const [savedDetail, setSavedDetail] = useState<SavedDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const initialLoad = useRef(true);
  const refresh = () => setRetry(n => n + 1);

  useEffect(() => {
    setExpanded(null);
    setSavedDetail(null);
  }, [period]);

  useEffect(() => {
    let active = true;
    setFailed(false);
    setResult(null);
    setError('');
    api.get(endpoint + '/period?period=' + period)
      .then((data: PeriodData) => {
        if (!active) return;
        if (data?.period !== period || data.forms?.length !== 3) {
          setFailed(true);
          return;
        }
        // Only choose on entry. Confirming a submission or paying must leave
        // the user in the period they are working on.
        const useCurrent = initialLoad.current && currentIfFiled &&
          data.forms.every(f => f.previousId || (!f.applicable && !f.blocked));
        initialLoad.current = false;
        if (useCurrent && currentIfFiled) onPeriodChange(currentIfFiled);
        else setResult(data);
      })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [period, retry]);

  async function action(work: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      const key = e instanceof Error ? e.message : 'vat_service_failed';
      setError(t('errors.' + key, { defaultValue: t('errors.vat_service_failed') }));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function saveDraft(data: PeriodData, form: FormState) {
    const saved: VatVersion = await api.post(endpoint + '/versions', {
      period: data.period, type: form.type, mode: form.previousId ? 'replacement' : 'original',
      previousId: form.previousId, snapshotHash: data.snapshotHash,
    });
    // The draft is committed. Keep it visible for a retry if the download fails.
    setResult({ ...data, versions: [saved, ...data.versions] });
    setSavedDetail(null);
    try {
      await api.download(endpoint + '/versions/' + saved.id + '/xml', form.type + '-' + data.period + '.xml');
      toast.success(t('exportSaved'));
    } catch {
      setError(t('draftDownloadFailed'));
    }
  }

  const data = result?.period === period ? result : null;
  const today = pragueDate();
  const due = data?.forms.filter(f => f.applicable && !f.previousId).length ?? 0;
  const blocked = data?.forms.some(f => f.blocked);
  const changed = data?.forms.some(f => f.changed);
  const documentLink = documentLinks(data?.documents ?? [], period);
  const purchases = new Map(data?.documents.map(d => [d.id, d.purchase]));
  const fullPeriod = periodDates(period);
  const completed = !!data && data.to < today;
  const available = availableFilingPeriods(profile);
  const outstanding = data?.outstanding?.filter(item => available.includes(item.period)) ?? [];
  const lastClosed = !completed && data
    ? available.filter(p => periodDates(p).to < new Date(today + 'T00:00:00')).pop()
    : null;
  const submittedReturn = data?.forms.some(f => f.type === 'DPHDP3' && f.previousId);
  const late = !!data && today > data.deadline && (due > 0 || blocked || !!data.payment?.remaining);
  const summary = blocked ? 'flow.pending' : changed ? 'flow.changed' : !completed ? 'flow.preview'
    : due ? 'flow.remaining' : data?.payment?.remaining ? 'payment.pending' : data?.forms.some(f => f.previousId) ? 'flow.complete' : 'flow.none';

  return (
    <>
      <section className="card space-y-4" aria-label={t('dashboard.title')}>
        <VatPeriodPicker profile={profile} period={period} type={expanded ?? 'DPHDP3'} disabled={busy}
          onChange={onPeriodChange} />
        {outstanding.length > 0 && <div className="space-y-2" aria-label={t('payment.earlier')}>
          {outstanding.map(item => (
            <button type="button" key={item.period} disabled={busy} onClick={() => onPeriodChange(item.period)}
              className={'flex min-h-11 w-full flex-wrap items-center justify-between gap-2 rounded-lg p-3 text-left text-sm ' +
                (today > item.deadline ? 'bg-danger-bg text-danger' : 'bg-accent-tint text-accent-link')}>
              <span className="font-medium tabular-nums">{t('payment.reminder', {
                period: periodLabel(item.period, i18n.language), amount: formatCurrency(item.remaining),
              })} · {t(today > item.deadline ? 'flow.late' : 'flow.deadline', { date: dateLabel(item.deadline) })}</span>
              <span className="underline">{t('payment.open')}</span>
            </button>
          ))}
        </div>}
        {lastClosed && !outstanding.some(item => item.period === lastClosed) && <button type="button" className="min-h-11 text-sm font-medium text-accent-link underline"
          disabled={busy} onClick={() => onPeriodChange(lastClosed)}>
          {t('flow.lastClosed', { period: periodLabel(lastClosed, i18n.language) })}
        </button>}
        {failed ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-danger">
            {t('dashboard.error')}
            <button type="button" className="btn btn-secondary" onClick={refresh}>{t('reload')}</button>
            <Link className="text-accent-link underline" to={'/vat-filings?section=profile&period=' + period}>{t('editTaxpayer')}</Link>
          </div>
        ) : !data ? <p role="status" className="text-sm text-text-muted">{t('loading')}</p> : <Balance data={data} />}
      </section>
      {data && (
        <section className="card space-y-4" aria-labelledby="vat-tasks">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="vat-tasks" className="text-lg font-semibold">{t('flow.title')}</h2>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-secondary inline-flex min-h-11 items-center gap-2" disabled={busy}
                onClick={() => void action(() => api.download(endpoint + '/register.xlsx?period=' + period + '&snapshotHash=' + data.snapshotHash +
                  '&lang=' + (i18n.language.startsWith('cs') ? 'cs' : 'en'), 'DPH-' + period + '.xlsx'))}>
                <Sheet className="size-4" aria-hidden="true" />{t('flow.excel')}
              </button>
              <Link className="btn btn-secondary inline-flex min-h-11 items-center" to="/expenses/new">{t('dashboard.newExpense')}</Link>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-accent-tint p-4" aria-live="polite">
            <div>
              <h3 className="font-semibold">{t(summary, { count: due })}</h3>
              {!blocked && changed && due > 0 && <p className="text-sm">{t('flow.remaining', { count: due })}</p>}
              {!submittedReturn && !data.excludedDocuments && !data.hasFilingBlockers && data.payable > 0 && <p className="text-sm tabular-nums">{t('flow.payment', {
                amount: formatCurrency(data.payable), date: dateLabel(data.deadline),
              })}</p>}
            </div>
            <div className={'flex items-center gap-2 text-sm font-medium tabular-nums ' + (late ? 'text-danger' : 'text-accent-link')}>
              <CalendarDays className="size-4" aria-hidden="true" />
              {t(late ? 'flow.late' : 'flow.deadline', { date: dateLabel(data.deadline) })}
            </div>
          </div>
          {data.payment && <VatPayment key={data.payment.versionId + '-' + data.payment.paid}
            payment={data.payment} deadline={data.deadline} busy={busy}
            onConfirm={(entry, undo) => void action(async () => {
              const url = endpoint + '/payments/' + period;
              if (undo) await api.delete(url, { ...entry, confirm: true });
              else await api.put(url, entry);
              refresh();
              toast.success(t(undo ? 'payment.removed' : 'payment.saved'));
            })} />}
          {data.issues.length > 0 && <ReviewIssues issues={data.issues} documentLink={documentLink} period={period}
            correction={id => {
              const purchase = purchases.get(id);
              return purchase && <VatPurchaseDecision purchase={purchase} period={period} busy={busy}
                onSave={values => void action(async () => {
                  await api.put(endpoint + '/documents/received/' + id, { ...values, snapshotHash: data.snapshotHash });
                  refresh();
                  toast.success(t('saved'));
                })} />;
            }} />}
          {error && <div role="alert" className="rounded-xl bg-danger-bg p-3 text-sm text-danger">
            {error}{' '}<button type="button" disabled={busy} className="min-h-11 underline" onClick={refresh}>{t('reload')}</button>
          </div>}
          <div className="divide-y divide-border">
            {data.forms.map(form => {
              const { type, previousId, previousSubmittedOn, changes } = form;
              const Icon = icons[type];
              const open = expanded === type;
              const versions = data.versions.filter(v => v.filing_type === type);
              const draft = versions.some(v => v.status === 'draft' && v.matches_snapshot !== false);
              const required = form.applicable && !previousId;
              const state = form.changed ? 'flow.changed' : previousId ? 'history.submitted' :
                form.blocked ? (required ? 'flow.waiting' : 'flow.unknown') :
                  !required ? 'flow.unneeded' : draft ? 'flow.prepared' : completed ? 'flow.due' : 'flow.preview';
              return (
                <article key={type} aria-labelledby={'title-' + type} className="py-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="hidden self-start rounded-xl bg-surface-sunken p-2 text-text-secondary sm:block">
                      <Icon className="size-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1 basis-64">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 id={'title-' + type} className="font-semibold">{t(type)}</h3>
                        <span className={'badge ' + (form.blocked || form.changed ? 'badge-overdue' : previousId ? 'badge-paid'
                          : required ? 'bg-accent-tint text-accent-link' : 'badge-draft')}>{t(state)}</span>
                      </div>
                      <p className="mt-1 text-sm text-text-secondary">{t(explanation(form, data, profile.status === 'identified'))}</p>
                      {previousSubmittedOn && <p className="mt-1 text-sm tabular-nums">{t('history.submittedOn', { date: dateLabel(previousSubmittedOn) })}</p>}
                    </div>
                    <button type="button" className="btn btn-secondary inline-flex min-h-11 items-center gap-2" disabled={busy}
                      aria-expanded={open} aria-controls={'panel-' + type} aria-describedby={'title-' + type}
                      onClick={() => { setExpanded(open ? null : type); setSavedDetail(null); }}>
                      {t(open ? 'flow.close' : versions.length ? 'flow.detail' : required ? 'flow.check' : 'flow.why')}
                      <ChevronDown aria-hidden="true" className={'size-4 ' + (open ? 'rotate-180' : '')} />
                    </button>
                  </div>
                  <div id={'panel-' + type} hidden={!open}>
                    {open && <div className="mt-4 space-y-4">
                      <div className="space-y-1 rounded-xl bg-surface-sunken p-4 text-sm">
                        <p>{t('flow.help.' + type)}</p>
                        {type !== 'DPHDP3' && <p className="tabular-nums text-text-secondary">
                          {formatDate(fullPeriod.from)} – {formatDate(fullPeriod.to)}
                        </p>}
                      </div>
                      {previousId && previousSubmittedOn && (
                        <div className="text-sm">
                          <h4 className="font-semibold">{t('history.comparedWith', { date: dateLabel(previousSubmittedOn) })}</h4>
                          <p>{t(form.changed ? 'changed' : 'unchanged')}</p>
                          {changes?.profile && <p>{t('profileChanged')}</p>}
                          {changes?.documents.map(id => {
                            const removed = changes.removed.find(d => d.id === id);
                            return removed ? <p key={id}>{t('history.removed', { number: removed.number })}</p> : documentLink(id);
                          })}
                          <button type="button" className="min-h-11 text-accent-link underline" disabled={busy}
                            onClick={() => void action(() => api.download(endpoint + '/versions/' + previousId + '/xml', type + '-' + period + '-' + previousId + '.xml'))}>
                            {t('history.downloadPrevious')}
                          </button>
                          {form.changed && !form.canReplace && <p className="text-danger">{t('flow.correction')}</p>}
                        </div>
                      )}
                      {form.applicable && form.blocked && <p className="text-sm text-danger">{t('flow.diagnostic')}</p>}
                      {form.applicable && <ReviewDetails review={{ ...data, type, issues: undefined,
                        partialPeriod: type === 'DPHDP3' && data.from.slice(-2) !== '01' ? { from: data.from, to: data.to } : undefined,
                      }} documentLink={documentLink} />}
                      {required && !form.blocked && !draft && (
                        <button type="button" className="btn btn-primary min-h-11" disabled={busy}
                          onClick={() => void action(() => saveDraft(data, form))}>{t('generate')}</button>
                      )}
                      {versions.length > 0 && (
                        <div className="space-y-3">
                          <h4 className="font-semibold">{t('versions')}</h4>
                          <VatVersions versions={versions} busy={busy}
                            onClearDetail={() => setSavedDetail(null)}
                            onInspect={v => void action(async () => setSavedDetail(await api.get(endpoint + '/versions/' + v.id)))}
                            onDownload={v => void action(() => api.download(endpoint + '/versions/' + v.id + '/xml', type + '-' + period + '-' + v.id + '.xml'))}
                            onChange={(v, op, date) => void action(async () => {
                              const updated = await updateVersion(v, op, date);
                              setSavedDetail(null);
                              if (op === 'mark-submitted') refresh();
                              else setResult({ ...data, versions: op === 'delete' ? data.versions.filter(item => item.id !== v.id)
                                : data.versions.map(item => item.id === v.id ? { ...item, ...updated } : item) });
                              toast.success(t('history.success.' + op));
                            })} />
                          {savedDetail && <SavedReview savedDetail={savedDetail} />}
                        </div>
                      )}
                      {((form.canReplace && today <= data.deadline) || (required && draft && !form.blocked)) && (
                        <details>
                          <summary className="cursor-pointer py-3 text-sm font-medium text-accent-link">{t('flow.options')}</summary>
                          {previousId && <p className="mb-3 text-sm">{t('issues.replacement_deadline')}</p>}
                          <button type="button" className="btn btn-primary min-h-11" disabled={busy}
                            onClick={() => void action(() => saveDraft(data, form))}>{t(previousId ? 'flow.replace' : 'generate')}</button>
                        </details>
                      )}
                    </div>}
                  </div>
                </article>
              );
            })}
          </div>
          <div className="flex items-start gap-2 border-t border-border pt-4 text-sm text-text-secondary">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p>{t('flow.submit')}{' '}<a className="text-accent-link underline" href="https://www.mojedane.cz/" target="_blank" rel="noopener noreferrer">MOJE daně</a></p>
          </div>
          <details className="text-sm text-text-secondary">
            <summary className="cursor-pointer py-2">{t('supportedScope')}</summary>
            <p className="mt-1">{t('scope')}</p>
          </details>
        </section>
      )}
    </>
  );
}
