import {
  blankFilingProfile as blankProfile,
  prefillFilingProfile,
  availableFilingPeriods,
  initialFilingPeriod,
  periodForDate,
} from '../utils/vatFilingForm';
import {
  ChartColumn,
  FileCheck2,
  Files,
  History,
  ListChecks,
  UserRound,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { api } from '../utils/api';
import { formatCurrency, formatDate } from '../utils/format';
import { SettingsGroup, SettingsRow } from '../components/SettingsList';
import StickySaveBar from '../components/StickySaveBar';
import ExpenseVatEditor from '../components/ExpenseVatEditor';
import VatVersions, { type VatVersion, type VersionAction } from '../components/VatVersions';
import VatDashboard from '../components/VatDashboard';
import { pragueDate, showVatNavigation } from '../utils/invoiceVat';
import VatPeriodPicker from '../components/VatPeriodPicker';
import type {
  FilingDocument,
  FilingMetadata,
  FilingProfile,
  FilingReview,
  FilingSnapshot,
  FilingType,
} from '../types/vatFiling';

const emptyMetadata: FilingMetadata = {
  classification: 'unsupported',
  country: '',
  vatId: '',
  counterpartyType: 'business',
  documentKind: 'ordinary',
  taxPoint: '',
  receivedDate: '',
  reference: '',
  deduction: 'unknown',
  deductibleTax: 0,
  claimPeriod: '',
  reverseChargeCode: '',
  exchangeRate: 0,
  exchangeRateDate: '',
  exchangeRateSource: 'recorded',
  reviewedFingerprint: '',
};
type ReviewData = {
  applicability?: { type: FilingType; applicable: boolean; reason: string }[];
  review: FilingReview;
  snapshotHash: string;
  previousId: string | null;
  previousSubmittedOn: string | null;
  changed: boolean | null;
  changes: {
    profile: boolean;
    documents: string[];
    removed: { id: string; number: string }[];
  } | null;
};
type Lists = {
  activities?: { c_nace: string; naz_nace: string }[];
  offices: { c_ufo: string; nazu_ufo: string }[];
  branches: { c_ufo: string; c_pracufo: string; nazu_pracufo: string }[];
  countries: { kod2: string; naz_zeme_c25: string; naz_zeme_a25: string }[];
};
function needsReview(d: FilingDocument) {
  const m = d.metadata;
  return !m || m.reviewedFingerprint !== d.fingerprint || m.classification === 'unsupported' ||
    (d.direction === 'received' && m.deduction === 'unknown');
}

function VatNavigation({ section, choose, busy = false, showOverview }: {
  section: string;
  choose: (value: string) => void;
  busy?: boolean;
  showOverview: boolean;
}) {
  const { t } = useTranslation('vat');
  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold text-text">{t('common:nav.vat')}</h1>
        {(section === 'review' || section === 'versions') && (
          <p className="mt-2 text-sm text-text-muted">{t('intro')}</p>
        )}
      </div>
      <nav
        className="flex flex-wrap gap-1 rounded-2xl border border-border bg-surface p-1"
        aria-label={t('title')}
      >
        {(
          [
            ['overview', ChartColumn],
            ['review', ListChecks],
            ['documents', Files],
            ['profile', UserRound],
            ['versions', History],
          ] as const
        ).filter(([s]) => s !== 'overview' || showOverview).map(([s, Icon]) => (
          <button
            key={s}
            className={`btn flex min-h-11 flex-1 basis-[40%] items-center justify-center gap-2 px-2 sm:basis-0 focus-visible:outline-2 focus-visible:outline-accent ${
              section === s
                ? 'bg-accent-tint text-accent-link'
                : 'text-text-secondary hover:bg-row-hover hover:text-text'
            }`}
            aria-current={section === s ? 'page' : undefined}
            disabled={busy}
            onClick={() => choose(s)}
          >
            <Icon
              className="hidden size-4 shrink-0 lg:block"
              aria-hidden="true"
            />
            <span className="leading-snug">{t(s)}</span>
          </button>
        ))}
      </nav>
    </>
  );
}

// Opening the overview needs only the summary, not all documents and saved filings.
export default function VatFilings() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const section = params.get('section');
  const frequency = user?.vatFilingFrequency;
  const effectiveFrom = user?.vatFilingEffectiveFrom;
  const periods = showVatNavigation(user) && frequency && effectiveFrom
    ? availableFilingPeriods({ frequency, effectiveFrom }) : [];

  if (!frequency || !periods.length || (section && section !== 'overview')) {
    return <FilingWorkspace showOverview={periods.length > 0} />;
  }

  const requested = params.get('period') ?? '';
  const current = periodForDate(pragueDate(), frequency);
  const period = periods.includes(requested) ? requested : (periods.find(p => p >= current) ?? periods[periods.length - 1]);
  return (
    <div className="max-w-6xl mx-auto space-y-5 pb-24">
      <VatNavigation section="overview" showOverview choose={next => {
        if (next !== 'overview') setParams({ section: next, period });
      }} />
      <VatDashboard
        key={user?.id}
        period={period}
        periods={periods}
        onPeriodChange={next => setParams({ section: 'overview', period: next }, { replace: true })}
      />
    </div>
  );
}

function FilingWorkspace({ showOverview }: { showOverview: boolean }) {
  const { refreshUser } = useAuth();
  const actionPending = useRef(false);
  const { t, i18n } = useTranslation('vat');
  const [params, setParams] = useSearchParams();
  const [workspace, setWorkspace] = useState<
    | (FilingSnapshot & {
        profileDefaults?: Partial<FilingProfile>;
        profileSourceAddress?: string;
      })
    | null
  >(null);
  const [lists, setLists] = useState<Lists>({
    offices: [],
    branches: [],
    countries: [],
  });
  const [profile, setProfile] = useState<FilingProfile>(blankProfile);
  const [versions, setVersions] = useState<VatVersion[]>([]);
  const [period, setPeriod] = useState('');
  const [type, setType] = useState<FilingType>('DPHDP3');
  const [mode, setMode] = useState('original');
  const [review, setReview] = useState<ReviewData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [metadata, setMetadata] = useState<FilingMetadata>(emptyMetadata);
  const [buckets, setBuckets] = useState<FilingDocument['buckets']>([]);
  const [savedDetail, setSavedDetail] = useState<{
    calculation: FilingReview;
    snapshot: FilingSnapshot;
  } | null>(null);
  const requestedSection = params.get('section');
  const section =
    requestedSection &&
    ['review', 'documents', 'profile', 'versions'].includes(requestedSection)
      ? requestedSection
      : workspace && !workspace.profile
        ? 'profile'
        : 'review';
  const [documentSearch, setDocumentSearch] = useState('');
  const selected = workspace?.documents.find(
    (d) => d.id === params.get('document'),
  );
  const [pendingOnly, setPendingOnly] = useState(false);
  const search = documentSearch.trim().toLocaleLowerCase();
  const visibleDocuments = section === 'documents' && !selected && workspace
    ? workspace.documents.filter(d =>
        (!pendingOnly || needsReview(d)) &&
        [d.number, d.sourceNumber, d.clientName].some(value => value?.toLocaleLowerCase().includes(search)))
    : [];
  const effective = workspace?.profile?.effectiveFrom;
  const beforeRegistration =
    workspace?.profile?.status === 'payer' &&
    effective &&
    metadata.taxPoint &&
    metadata.taxPoint < effective;
  const claiming =
    selected?.direction === 'received' &&
    (metadata.deduction === 'full' || metadata.deduction === 'partial');
  const atRegistration =
    claiming && beforeRegistration && metadata.classification === 'domestic';
  const automatic =
    atRegistration || metadata.deduction === 'partial' || !!metadata.assetKind;
  const approvalYear = Number(profile.effectiveFrom.slice(0, 4)) + 1;
  const showApproval = profile.status === 'payer' && profile.frequency === 'quarterly' &&
    availableFilingPeriods(profile).some((p) => p.startsWith(approvalYear + '-'));
  const dirty =
    section === 'profile' &&
    (!workspace?.profile ||
      (workspace.profile.status === 'payer') !== workspace.vatPayer ||
      profile.quarterlyApprovalYear !== workspace.profile.quarterlyApprovalYear ||
      Object.keys(blankProfile).some(
        (key) =>
          profile[key as keyof FilingProfile] !==
          (workspace.profile?.[key as keyof FilingProfile] ??
            blankProfile[key as keyof FilingProfile]),
      ));
  const endpoint = '/vat-filings';
  const reportError = (e: unknown) => {
    const key = e instanceof Error ? e.message : 'vat_service_failed';
    setError(
      t(`errors.${key}`, { defaultValue: t('errors.vat_service_failed') }),
    );
  };
  async function load() {
    const [data, history, codes] = await Promise.all([
      api.get(`${endpoint}/workspace`),
      api.get(`${endpoint}/versions`),
      api.get(`${endpoint}/code-lists`),
    ]);
    setWorkspace(data);
    setProfile(prefillFilingProfile(data.profile, data.profileDefaults));
    setVersions(history);
    setSavedDetail(null);
    setLists(codes);
    setPeriod((current) => {
      const requested = current || params.get('period') || '';
      return availableFilingPeriods(data.profile).includes(requested)
        ? requested
        : initialFilingPeriod(data.profile);
    });
    setReview(null);
  }
  useEffect(() => {
    void load().catch(reportError);
  }, []);
  // Initialize before the editor becomes interactive; a passive effect can
  // overwrite a first edit made immediately after the document appears.
  useLayoutEffect(() => {
    if (selected) {
      setMetadata({
        ...emptyMetadata,
        taxPoint: selected.deliveryDate || selected.issueDate,
        vatId: selected.clientVatId,
        ...selected.metadata,
        ...(selected.metadata?.registrationDate !== effective && {
          registrationClaim: undefined,
          registrationDate: undefined,
        }),
      });
      setBuckets(selected.buckets);
    }
  }, [selected, effective]);
  async function action(work: () => Promise<void>) {
    if (actionPending.current) return;
    actionPending.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      reportError(e);
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  }
  function downloadVersion(id: string, type: string, period: string) {
    return action(() => api.download(
      `${endpoint}/versions/${id}/xml`, `${type}-${period}-${id}.xml`,
    ));
  }

  function changeVersion(version: VatVersion, op: VersionAction, submittedOn?: string) {
    void action(async () => {
      const url = `${endpoint}/versions/${version.id}`;
      if (op === 'delete') {
        await api.delete(url, { confirm: true });
        setVersions(current => current.filter(v => v.id !== version.id));
      } else {
        const updated = await api.post(`${url}/${op}`, submittedOn ? { submittedOn } : {});
        setVersions(current => current.map(v => v.id === version.id ? { ...v, ...updated } : v));
      }
      setSavedDetail(null);
      setReview(null);
      toast.success(t('history.success.' + op));
    });
  }

  const choose = (value: string, id?: string) => {
    setError('');
    setSavedDetail(null);
    setParams({ section: value, ...(period ? { period } : {}), ...(id ? { document: id } : {}) });
  };
  async function saveDraft({ review, snapshotHash }: ReviewData) {
    const saved: VatVersion = await api.post(`${endpoint}/versions`, {
      period: review.period,
      type: review.type,
      mode: review.mode,
      snapshotHash,
    });
    // The draft is committed. A failed download should only retry its XML.
    setVersions(current => [saved, ...current]);
    setReview(null);
    try {
      await api.download(`${endpoint}/versions/${saved.id}/xml`, `${review.type}-${review.period}.xml`);
      toast.success(t('exportSaved'));
    } catch {
      choose('versions');
      toast.error(t('draftDownloadFailed'));
    }
  }

  function updateProfile(name: keyof FilingProfile, value: string) {
    setProfile(previous => {
      const updated = { ...previous, [name]: value };
      if (['effectiveFrom', 'status', 'frequency', 'vatId'].includes(name) && value !== previous[name])
        delete updated.quarterlyApprovalYear;
      return updated;
    });
  }
  const field = (name: keyof FilingProfile, inputType = 'text') => (
    <label className="label" key={name}>
      {t(`fields.${name}`)}
      <input
        className="input mt-1 min-w-0"
        type={inputType}
        maxLength={name === 'houseOrientation' ? 4 : 150}
        required={name === 'effectiveFrom' && profile.status !== 'nonpayer'}
        list={name === 'activityCode' ? 'vat-activities' : undefined}
        value={profile[name] ?? ''}
        onInput={inputType === 'date' ? (e) => updateProfile(name, e.currentTarget.value) : undefined}
        onChange={(e) => updateProfile(name, e.target.value)}
      />
    </label>
  );
  const metaField = (name: keyof FilingMetadata, inputType = 'text') => (
    <label className="label" key={name}>
      {t(`fields.${name}`)}
      <input
        className="input mt-1 min-w-0"
        type={inputType}
        maxLength={150}
        step={inputType === 'number' ? '0.0001' : undefined}
        value={metadata[name] ?? ''}
        onInput={
          inputType === 'date'
            ? (e) => {
                const value = e.currentTarget.value;
                setMetadata((previous) => ({ ...previous, [name]: value }));
              }
            : undefined
        }
        onChange={(e) =>
          setMetadata({
            ...metadata,
            [name]:
              inputType === 'number' ? Number(e.target.value) : e.target.value,
          })
        }
      />
    </label>
  );
  const metaSelect = (name: keyof FilingMetadata, values: string[]) => (
    <label className="label">
      {t(`fields.${name}`)}
      <select
        className="input mt-1 min-w-0"
        value={metadata[name] ?? ''}
        onChange={(e) => {
          const value = e.target.value;
          setMetadata((previous) => ({
            ...previous,
            [name]: value,
            ...(name === 'deduction' &&
              value !== 'partial' && { businessPercent: undefined }),
            ...(name === 'deduction' &&
              (value === 'none' || value === 'unknown') && {
                deductibleTax: 0,
                claimPeriod: '',
                assetKind: undefined,
                assetUseDate: undefined,
                registrationClaim: undefined,
              }),
          }));
        }}
      >
        {values.map((v) => (
          <option key={v} value={v}>
            {t(`options.${v}`)}
          </option>
        ))}
      </select>
    </label>
  );
  const documentLink = (id: string) => {
    const d = (savedDetail?.snapshot?.documents || workspace?.documents)?.find(
      (d) => d.id === id,
    );
    return (
      <button
        key={id}
        type="button"
        className="text-accent underline text-sm mr-3 py-1 break-all"
        onClick={() => choose('documents', id)}
      >
        {d?.number || id}
      </button>
    );
  };
  const showReview = (r: FilingReview) => (
    <div className="space-y-4">
      <p className="text-sm text-text-muted">{t(`reasons.${r.reason}`)}</p>
      {r.partialPeriod && (
        <p className="text-sm font-medium tabular-nums">
          {t('partialPeriod', {
            from: formatDate(`${r.partialPeriod.from}T00:00:00`),
            to: formatDate(`${r.partialPeriod.to}T00:00:00`),
          })}
        </p>
      )}
      <ul className="space-y-2" aria-label={t('validation')}>
        {r.issues.map((issue, index) => (
          <li
            key={index}
            className={`rounded-lg p-3 text-sm ${issue.severity === 'blocker' ? 'bg-danger-bg text-danger' : 'bg-surface-sunken text-text-secondary'}`}
          >
            <strong>{t(issue.severity)}: </strong>
            {t(`issues.${issue.code}`)}{' '}
            {issue.field && <span>({t(`fields.${issue.field}`)})</span>}{' '}
            {issue.documentId
              ? documentLink(issue.documentId)
              : issue.severity === 'blocker' && (
                  <button
                    type="button"
                    className="underline ml-2"
                    onClick={() => choose('profile')}
                  >
                    {t('editTaxpayer')}
                  </button>
                )}
          </li>
        ))}
      </ul>
      <div className="overflow-x-auto">
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr className="text-left text-text-muted">
              <th className="p-2">{t('row')}</th>
              <th className="p-2">{t('base')}</th>
              <th className="p-2">{t('tax')}</th>
              <th className="p-2">{t('documents')}</th>
            </tr>
          </thead>
          <tbody>
            {r.type === 'DPHDP3'
              ? Object.entries(r.rows).map(([n, row]) => (
                  <tr key={n} className="border-t border-border">
                    <th className="p-2 text-left">
                      {n}
                      {['45', '47', '50', '51', '62', '63', '64', '65'].includes(n) && (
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
  return (
    <div className="max-w-6xl mx-auto space-y-5 pb-24">
      <VatNavigation section={section} busy={busy} choose={choose} showOverview={showOverview} />
      {error && (
        <div
          role="alert"
          className="bg-danger-bg text-danger rounded-lg p-3 space-y-2"
        >
          <p>{error}</p>
          <button
            type="button"
            disabled={busy}
            className="btn btn-secondary"
            onClick={() => void action(load)}
          >
            {t('reload')}
          </button>
        </div>
      )}
      {!workspace && !error && <p role="status">{t('loading')}</p>}
      {workspace && section === 'profile' && (
        <form
          className="card space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            void action(async () => {
              await api.put(`${endpoint}/profile`, {
                ...profile,
                quarterlyApprovalYear: showApproval && profile.quarterlyApprovalYear === approvalYear
                  ? approvalYear : undefined,
              });
              await load();
              await refreshUser();
              if (
                profile.frequency !== workspace.profile?.frequency ||
                profile.effectiveFrom !== workspace.profile?.effectiveFrom
              )
                setPeriod(initialFilingPeriod(profile));
              toast.success(t('saved'));
            });
          }}
        >
          <div className="rounded-xl bg-surface-sunken p-4 space-y-2 text-sm text-text-secondary">
            <p>{t('prefillHint')}</p>
            {workspace.profileSourceAddress && (
              <p className="break-words">
                <strong>{t('sourceAddress')}: </strong>
                {workspace.profileSourceAddress}
              </p>
            )}
            <Link className="text-accent underline" to="/profile/company">
              {t('openProfile')}
            </Link>
          </div>
          <p className="text-sm text-text-muted">{t('profileHint')}</p>
          {profile.status !== 'nonpayer' && profile.vatId &&
            profile.vatId.replace(/\s/g, '').toUpperCase() !== workspace.profileDefaults?.vatId && (
              <p className="rounded-xl bg-accent-tint p-3 text-sm text-text" role="status">
                {t('companyVatMismatch')}{' '}
                <Link className="text-accent-link underline" to="/profile/company">{t('openProfile')}</Link>
              </p>
            )}
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {(['status', 'personType', 'frequency'] as const).map((k) => (
              <label key={k} className="label">
                {t(`fields.${k}`)}
                <select
                  className="input mt-1 min-w-0"
                  value={profile[k]}
                  onChange={(e) => updateProfile(k, e.target.value)}
                >
                  {(k === 'status'
                    ? ['nonpayer', 'payer', 'identified']
                    : k === 'personType'
                      ? ['individual', 'legal']
                      : ['monthly', 'quarterly']
                  ).map((v) => (
                    <option key={v} value={v}>
                      {t(`options.${v}`)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {(
              [
                'vatId',
                'firstName',
                'lastName',
                'street',
                'houseNumber',
                'houseOrientation',
                'city',
                'postcode',
                'activityCode',
                'email',
              ] as const
            ).map((k) => field(k))}
            {field('effectiveFrom', 'date')}
            <label className="label">
              {t('fields.taxOffice')}
              <select
                className="input mt-1 min-w-0"
                value={profile.taxOffice}
                onChange={(e) =>
                  setProfile({
                    ...profile,
                    taxOffice: e.target.value,
                    taxOfficeBranch: '',
                  })
                }
              >
                <option value="">{t('select')}</option>
                {lists.offices.map((o) => (
                  <option key={o.c_ufo} value={o.c_ufo}>
                    {o.nazu_ufo}
                  </option>
                ))}
              </select>
            </label>
            <label className="label">
              {t('fields.taxOfficeBranch')}
              <select
                className="input mt-1 min-w-0"
                value={profile.taxOfficeBranch}
                onChange={(e) =>
                  setProfile({ ...profile, taxOfficeBranch: e.target.value })
                }
              >
                <option value="">{t('select')}</option>
                {lists.branches
                  .filter((o) => o.c_ufo === profile.taxOffice)
                  .map((o) => (
                    <option key={o.c_pracufo} value={o.c_pracufo}>
                      {o.nazu_pracufo}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          {showApproval && (
            <label className="flex items-start gap-3 text-sm text-text-secondary">
              <input
                type="checkbox"
                className="mt-0.5 size-4 shrink-0 accent-accent"
                checked={profile.quarterlyApprovalYear === approvalYear}
                onChange={(e) => setProfile({
                  ...profile,
                  quarterlyApprovalYear: e.target.checked ? approvalYear : undefined,
                })}
              />
              {t('quarterlyApproval', { year: approvalYear })}
            </label>
          )}
          <datalist id="vat-activities">
            {lists.activities?.map((a) => (
              <option key={a.c_nace} value={a.c_nace}>
                {a.naz_nace}
              </option>
            ))}
          </datalist>
          <StickySaveBar
            show={dirty}
            saving={busy}
            saveLabel={t('save')}
            savingLabel={t('saving')}
            message={t('unsaved')}
            discardLabel={t('discard')}
            onDiscard={() =>
              setProfile(
                prefillFilingProfile(
                  workspace.profile,
                  workspace.profileDefaults,
                ),
              )
            }
          />
        </form>
      )}
      {workspace && section === 'documents' && !selected && (
        <section className="space-y-3">
          <label className="label">
            {t('searchDocuments')}
            <input
              className="input mt-1"
              type="search"
              value={documentSearch}
              onChange={(e) => setDocumentSearch(e.target.value)}
            />
          </label>
          {workspace.documents.length > 0 && (
            <label className="flex min-h-11 items-center gap-2 text-sm text-text">
              <input type="checkbox" className="size-4 accent-accent" checked={pendingOnly}
                onChange={e => setPendingOnly(e.target.checked)} />
              {t('pendingOnly')}
            </label>
          )}
          {workspace.documents.length === 0 && (
            <div className="card text-sm text-text-muted">
              {t('noDocuments')}
            </div>
          )}
          <SettingsGroup caption={t('documentHint')} inset="label">
            {visibleDocuments.map((d) => (
              <SettingsRow
                key={`${d.direction}-${d.id}`}
                label={`${d.number} · ${d.clientName}`}
                value={t(needsReview(d) ? 'needsReview' : 'reviewed')}
                onClick={() => choose('documents', d.id)}
              />
            ))}
          </SettingsGroup>
          {workspace.documents.length > 0 && !visibleDocuments.length && (
            <p className="text-sm text-text-muted">{t('noMatches')}</p>
          )}
        </section>
      )}
      {workspace && section === 'documents' && selected && (
        <form
          className="card space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            void action(async () => {
              await api.put(
                `${endpoint}/documents/${selected.direction}/${selected.id}`,
                {
                  ...metadata,
                  registrationClaim: atRegistration
                    ? metadata.registrationClaim
                    : undefined,
                  registrationDate: atRegistration ? effective : undefined,
                  claimPeriod: atRegistration
                    ? effective.slice(0, 7)
                    : metadata.claimPeriod,
                  fingerprint: selected.fingerprint,
                  ...(selected.direction === 'received' ? { buckets } : {}),
                },
              );
              await load();
              toast.success(t('saved'));
            });
          }}
        >
          <div className="flex flex-wrap justify-between gap-3">
            <h2 className="font-semibold">
              {selected.number} · {selected.clientName}
            </h2>
            <Link
              className="text-accent underline"
              to={`/${selected.direction === 'issued' ? 'invoices' : 'expenses'}/${selected.id}`}
            >
              {t('openDocument')}
            </Link>
          </div>
          <p className="text-sm text-text-muted">
            {t('metadataHint')}{' '}
            {formatCurrency(selected.total, selected.currency)}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {metaSelect('classification', [
              'unsupported',
              'domestic',
              'domestic_reverse_charge',
              'eu_service',
              'nonpayer_domestic',
            ])}
            {selected.direction === 'received' &&
              workspace.profile?.status === 'payer' &&
              metadata.classification === 'nonpayer_domestic' && (
                <p className="self-end text-sm text-text-muted">{t('nonpayerPurchase')}</p>
              )}
            {metaSelect('documentKind', [
              'ordinary',
              'advance',
              'correction',
              'other',
            ])}
            {metaSelect('counterpartyType', ['business', 'consumer'])}
            <label className="label">
              {t('fields.country')}
              <select
                className="input mt-1 min-w-0"
                value={metadata.country}
                onChange={(e) =>
                  setMetadata({ ...metadata, country: e.target.value })
                }
              >
                <option value="">{t('select')}</option>
                {[...lists.countries]
                  .sort((a, b) =>
                    (i18n.language === 'en'
                      ? a.naz_zeme_a25
                      : a.naz_zeme_c25
                    ).localeCompare(
                      i18n.language === 'en' ? b.naz_zeme_a25 : b.naz_zeme_c25,
                      i18n.language,
                    ),
                  )
                  .map((c) => (
                    <option key={c.kod2} value={c.kod2}>
                      {i18n.language === 'en' ? c.naz_zeme_a25 : c.naz_zeme_c25}
                    </option>
                  ))}
              </select>
            </label>
            {metaField('vatId')}
            {metaField('taxPoint', 'date')}
            {metaField('reference')}
            {metadata.classification === 'domestic_reverse_charge' &&
              metaField('reverseChargeCode')}
            {selected.direction === 'received' && (
              <>
                {metaField('receivedDate', 'date')}
                {metaSelect('deduction', [
                  'unknown',
                  'full',
                  'none',
                  'partial',
                ])}
                {claiming && (
                  <>
                    {metadata.deduction === 'partial' && (
                      <label className="label">
                        {t('fields.businessPercent')}
                        <input
                          type="number"
                          min={1}
                          max={99}
                          step={1}
                          required
                          className="input mt-1 min-w-0 tabular-nums"
                          value={metadata.businessPercent ?? ''}
                          onChange={(e) =>
                            setMetadata({
                              ...metadata,
                              businessPercent: e.target.value
                                ? Number(e.target.value)
                                : undefined,
                            })
                          }
                        />
                        <span className="block mt-1 text-xs text-text-muted">
                          {t('ratioHint')}
                        </span>
                      </label>
                    )}
                    {atRegistration ? (
                      <label className="label">
                        {t('fields.registrationClaim', {
                          date: formatDate(`${effective}T00:00:00`),
                        })}
                        <select
                          className="input mt-1 min-w-0"
                          required
                          value={metadata.registrationClaim ?? ''}
                          onChange={(e) =>
                            setMetadata({
                              ...metadata,
                              registrationClaim: e.target
                                .value as FilingMetadata['registrationClaim'],
                            })
                          }
                        >
                          <option value="">{t('select')}</option>
                          <option value="property">
                            {t('options.property')}
                          </option>
                          <option value="investment">
                            {t('options.investment')}
                          </option>
                        </select>
                      </label>
                    ) : (
                      <label className="label">
                        {t('fields.claimPeriod')}
                        <select
                          className="input mt-1 min-w-0"
                          value={metadata.claimPeriod}
                          onChange={(e) =>
                            setMetadata({
                              ...metadata,
                              claimPeriod: e.target.value,
                            })
                          }
                        >
                          <option value="">{t('select')}</option>
                          {availableFilingPeriods(workspace.profile).map(
                            (p) => (
                              <option key={p}>{p}</option>
                            ),
                          )}
                        </select>
                      </label>
                    )}
                    <label className="label">
                      {t('fields.assetKind')}
                      <select
                        className="input mt-1 min-w-0"
                        required={
                          !!atRegistration &&
                          metadata.registrationClaim === 'investment'
                        }
                        value={metadata.assetKind ?? ''}
                        onChange={(e) =>
                          setMetadata({
                            ...metadata,
                            assetKind: (e.target.value ||
                              undefined) as FilingMetadata['assetKind'],
                            assetUseDate: e.target.value
                              ? metadata.assetUseDate
                              : undefined,
                          })
                        }
                      >
                        <option value="">{t('options.noAsset')}</option>
                        {['movable', 'car', 'immovable'].map((kind) => (
                          <option key={kind} value={kind}>
                            {t(`options.${kind}`)}
                          </option>
                        ))}
                      </select>
                    </label>
                    {metadata.assetKind && (
                      <label className="label">
                        {t('fields.assetUseDate')}
                        <input
                          type="date"
                          required
                          min={metadata.taxPoint}
                          className="input mt-1 min-w-0"
                          value={metadata.assetUseDate ?? ''}
                          onChange={(e) =>
                            setMetadata({
                              ...metadata,
                              assetUseDate: e.target.value,
                            })
                          }
                        />
                      </label>
                    )}
                    {!automatic && metaField('deductibleTax', 'number')}
                  </>
                )}
              </>
            )}
            {selected.currency === 'EUR' && (
              <>
                {metaField('exchangeRate', 'number')}
                {metaField('exchangeRateDate', 'date')}
                {metaSelect('exchangeRateSource', ['recorded', 'cnb'])}
                <button
                  type="button"
                  disabled={busy || !metadata.taxPoint}
                  className="btn btn-secondary self-end"
                  onClick={() =>
                    void action(async () => {
                      const r = await api.get(
                        `${endpoint}/exchange-rate?date=${metadata.taxPoint}`,
                      );
                      if (!r) throw new Error('rate_unavailable');
                      setMetadata({
                        ...metadata,
                        exchangeRate: r.rate,
                        exchangeRateDate: metadata.taxPoint,
                        exchangeRateSource: 'cnb',
                      });
                    })
                  }
                >
                  {t('getRate')}
                </button>
              </>
            )}
          </div>
          {beforeRegistration &&
            selected.direction === 'issued' &&
            metadata.taxPoint.slice(0, 4) === effective.slice(0, 4) && (
              <p className="text-sm text-text-secondary">
                {t('priorSaleHint')}
              </p>
            )}
          {claiming && automatic && (
            <div className="rounded-xl bg-surface-sunken p-4 space-y-2 text-sm text-text-secondary">
              {atRegistration && (
                <p>
                  {t('registrationHint', { period: effective.slice(0, 7) })}
                </p>
              )}
              {metadata.assetKind && <p>{t('assetHint')}</p>}
              <p>{t('autoHint')}</p>
              {selected.metadata &&
                selected.metadata.reviewedFingerprint ===
                  selected.fingerprint &&
                (!selected.metadata.registrationClaim ||
                  selected.metadata.registrationDate === effective) &&
                (selected.metadata.deduction === 'partial' ||
                  selected.metadata.assetKind ||
                  selected.metadata.registrationClaim) && (
                  <p className="font-medium tabular-nums">
                    {t('savedDeduction', {
                      amount: formatCurrency(selected.metadata.deductibleTax),
                    })}
                  </p>
                )}
            </div>
          )}
          {selected.direction === 'received' && (
            <ExpenseVatEditor buckets={buckets} onChange={setBuckets} />
          )}
          <p className="text-sm text-text-muted">{t('scope')}</p>
          <button className="btn btn-primary" disabled={busy}>
            {t(busy ? 'saving' : 'saveReview')}
          </button>
        </form>
      )}
      {workspace && section === 'review' && (
        <section className="card space-y-5">
          {period ? (
            <VatPeriodPicker
              profile={workspace.profile}
              period={period}
              type={type}
              disabled={busy}
              onChange={(next) => {
                setPeriod(next);
                setParams({ section: 'review', period: next }, { replace: true });
                setReview(null);
                setError('');
              }}
            />
          ) : (
            <div className="rounded-xl bg-surface-sunken p-4 text-sm">
              <p>{t('noPeriods')}</p>
              <button
                className="mt-2 text-accent-link underline"
                disabled={busy}
                onClick={() => choose('profile')}
              >
                {t('editTaxpayer')}
              </button>
            </div>
          )}
          <div className="grid items-end gap-4 border-t border-border pt-5 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto]">
            <label className="label mb-0 min-w-0">
              {t('filingType')}
              <select
                className="input mt-1 min-w-0"
                disabled={busy}
                value={type}
                onChange={(e) => {
                  setType(e.target.value as FilingType);
                  if (e.target.value === 'DPHSHV') setMode('original');
                  setReview(null);
                }}
              >
                {(['DPHDP3', 'DPHKH1', 'DPHSHV'] as const).map((f) => (
                  <option key={f} value={f}>
                    {t(f)}
                  </option>
                ))}
              </select>
            </label>
            <label className="label mb-0 min-w-0">
              {t('filingMode')}
              <select
                className="input mt-1 min-w-0"
                disabled={busy}
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value);
                  setReview(null);
                }}
              >
                <option value="original">{t('original')}</option>
                <option value="replacement" disabled={type === 'DPHSHV'}>
                  {t('replacement')}
                </option>
              </select>
            </label>
            <button
              className="btn btn-primary flex min-h-[42px] items-center justify-center gap-2 sm:col-span-2 lg:col-span-1"
              disabled={busy || !period}
              onClick={() =>
                void action(async () => {
                  setReview(null);
                  setReview(
                    await api.post(`${endpoint}/review`, {
                      period,
                      type,
                      mode,
                    }),
                  );
                })
              }
            >
              <FileCheck2 className="size-4" aria-hidden="true" />
              {t(busy ? 'loading' : 'calculate')}
            </button>
          </div>
          <details className="text-sm text-text-secondary">
            <summary className="cursor-pointer">{t('supportedScope')}</summary>
            <p className="mt-2">{t('scope')}</p>
          </details>
          {review && (
            <>
              {review.applicability && (
                <div className="grid sm:grid-cols-3 gap-3">
                  {review.applicability.map((f) => (
                    <div
                      key={f.type}
                      className="rounded-xl border border-border p-3"
                    >
                      <strong className="text-sm">{t(f.type)}</strong>
                      <p className="text-sm mt-1 text-text-muted">
                        {t(`reasons.${f.reason}`)}
                      </p>
                    </div>
                  ))}
                </div>
              )}
              {showReview(review.review)}
              <div className="space-y-1 rounded-xl bg-surface-sunken p-4 text-sm">
                {review.previousId && review.previousSubmittedOn ? (
                  <>
                    <h3 className="font-semibold text-text">
                      {t('history.comparedWith', { date: formatDate(review.previousSubmittedOn + 'T00:00:00') })}
                    </h3>
                    <p>{t(review.changed ? 'changed' : 'unchanged')}</p>
                    {review.changes?.profile && <p>{t('profileChanged')}</p>}
                    {review.changes?.documents.map(id => {
                      const removed = review.changes?.removed?.find(d => d.id === id);
                      return removed
                        ? <p key={id}>{t('history.removed', { number: removed.number })}</p>
                        : documentLink(id);
                    })}
                    <button className="min-h-11 text-accent-link underline" disabled={busy}
                      onClick={() => void downloadVersion(review.previousId!, review.review.type, review.review.period)}>
                      {t('history.downloadPrevious')}
                    </button>
                  </>
                ) : <p className="text-text-muted">{t('firstVersion')}</p>}
              </div>
              <button
                className="btn btn-primary"
                disabled={
                  busy ||
                  !review.review.applicable ||
                  review.review.issues.some((i) => i.severity === 'blocker')
                }
                onClick={() => void action(() => saveDraft(review))}
              >
                {t('generate')}
              </button>
            </>
          )}
        </section>
      )}
      {workspace && section === 'versions' && (
        <section className="space-y-3">
          <VatVersions
            versions={versions}
            busy={busy}
            onReview={() => choose('review')}
            onClearDetail={() => setSavedDetail(null)}
            onInspect={v => void action(async () => {
              setSavedDetail(await api.get(`${endpoint}/versions/${v.id}`));
            })}
            onDownload={v => void downloadVersion(v.id, v.filing_type, v.period)}
            onChange={changeVersion}
          />
          {savedDetail && (
            <div className="card space-y-4">
              <h2 className="font-semibold">{t('snapshot')}</h2>
              <p className="text-sm">
                {savedDetail.snapshot?.profile?.firstName}{' '}
                {savedDetail.snapshot?.profile?.lastName} ·{' '}
                {savedDetail.snapshot?.profile?.vatId}
              </p>
              {showReview(savedDetail.calculation)}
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
          )}
        </section>
      )}
    </div>
  );
}
