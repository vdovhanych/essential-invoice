import {
  blankFilingProfile as blankProfile,
  prefillFilingProfile,
  availableFilingPeriods,
  initialFilingPeriod,
  periodForDate,
} from '../utils/vatFilingForm';
import {
  ChartColumn,
  Files,
  History,
  UserRound,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { api } from '../utils/api';
import { formatCurrency, formatDate } from '../utils/format';
import { SettingsGroup, SettingsRow } from '../components/SettingsList';
import StickySaveBar from '../components/StickySaveBar';
import VatAiImport from '../components/VatAiImport';
import { registrationOption, suggestedMetadata, suggestedPeriod, type VatSuggestion } from '../utils/expenseVatSuggestion';
import ExpenseVatEditor from '../components/ExpenseVatEditor';
import VatVersions, { updateVersion, type VatVersion, type VersionAction } from '../components/VatVersions';
import VatDashboard from '../components/VatDashboard';
import { flatTaxAvailability, pragueDate, showVatFeatures } from '../utils/invoiceVat';
import { SavedReview, type SavedDetail } from '../components/VatReview';
import type {
  FilingDocument,
  FilingMetadata,
  FilingProfile,
  FilingSnapshot,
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

const filingTabs = [
  ['overview', ChartColumn],
  ['documents', Files],
  ['profile', UserRound],
  ['versions', History],
] as const;

function VatNavigation({ section, choose, busy = false, tabs = filingTabs }: {
  section: string;
  choose: (value: string) => void;
  busy?: boolean;
  tabs?: ReadonlyArray<typeof filingTabs[number]>;
}) {
  const { t } = useTranslation('vat');
  if (tabs.length === 1) {
    return <h1 className="text-2xl font-semibold text-text">{t('dashboard.setup')}</h1>;
  }
  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold text-text">{t('common:nav.vat')}</h1>
        {(section === 'versions') && (
          <p className="mt-2 text-sm text-text-muted">{t('intro')}</p>
        )}
      </div>
      <nav
        className="flex flex-wrap gap-1 rounded-2xl border border-border bg-surface p-1"
        aria-label={t('title')}
      >
        {tabs.map(([s, Icon]) => (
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

// The period endpoint includes all three forms without the editor’s full ledger and code lists.
export default function VatFilings() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const section = params.get('section');
  const frequency = user?.vatFilingFrequency;
  const effectiveFrom = user?.vatFilingEffectiveFrom;
  const showVat = showVatFeatures(user);
  const periods = showVat && frequency && effectiveFrom
    ? availableFilingPeriods({ frequency, effectiveFrom }) : [];

  if (!frequency || !periods.length || (section && !['overview', 'review'].includes(section))) {
    return <FilingWorkspace showVat={showVat} showOverview={periods.length > 0} />;
  }

  const requested = params.get('period') ?? '';
  const current = periodForDate(pragueDate(), frequency);
  const currentAvailable = periods.find(p => p >= current) ?? periods[periods.length - 1];
  const automatic = !periods.includes(requested);
  const lastClosed = periods.filter(p => p < current).pop();
  const period = automatic ? (lastClosed ?? currentAvailable) : requested;
  return (
    <div className="max-w-6xl mx-auto space-y-5 pb-24">
      <VatNavigation section="overview" choose={next => {
        if (next !== 'overview') setParams({ section: next, period });
      }} />
      <VatDashboard
        key={String(user?.id) + (automatic ? '-default' : '-selected')}
        period={period}
        currentIfFiled={automatic && period !== currentAvailable ? currentAvailable : undefined}
        profile={{ frequency, effectiveFrom: effectiveFrom!, status: user?.vatFilingStatus ?? 'payer' }}
        onPeriodChange={next => setParams({ section: 'overview', period: next }, { replace: true })}
      />
    </div>
  );
}

type Workspace = FilingSnapshot & {
  profileDefaults?: Partial<FilingProfile>;
  profileSourceAddress?: string;
};

function initialProfile({ profile, vatPayer, profileDefaults }: Workspace) {
  return prefillFilingProfile(profile, {
    status: vatPayer ? 'payer' : 'nonpayer',
    ...profileDefaults,
  });
}

function FilingWorkspace({ showVat, showOverview }: { showVat: boolean; showOverview: boolean }) {
  const { user, refreshUser } = useAuth();
  const actionPending = useRef(false);
  const loadRevision = useRef(0);
  const { t, i18n } = useTranslation('vat');
  const [params, setParams] = useSearchParams();
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [lists, setLists] = useState<Lists>({
    offices: [],
    branches: [],
    countries: [],
  });
  const [profile, setProfile] = useState<FilingProfile>(blankProfile);
  const [versions, setVersions] = useState<VatVersion[]>([]);
  const [period, setPeriod] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const handoff = useRef<{ expenseId: string; suggestion: VatSuggestion } | null>(useLocation().state);
  const [proposal, setProposal] = useState<{ previous: FilingMetadata; buckets: FilingDocument['buckets'] } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [metadata, setMetadata] = useState<FilingMetadata>(emptyMetadata);
  const [buckets, setBuckets] = useState<FilingDocument['buckets']>([]);
  const [savedDetail, setSavedDetail] = useState<SavedDetail | null>(null);
  // Use the same choices for direct links and navigation. Former payers retain their XML history.
  const hasOverview = showVat && (showOverview || !!workspace?.profile && workspace.profile.status !== 'nonpayer');
  const tabs = filingTabs.filter(([key]) => {
    if (key === 'overview') return hasOverview;
    return showVat || key === 'profile' || (key === 'versions' && versions.length > 0);
  });
  const section = tabs.find(([key]) => key === params.get('section'))?.[0] ?? (hasOverview ? 'overview' : 'profile');
  const [documentSearch, setDocumentSearch] = useState('');
  const selected = section === 'documents' ? workspace?.documents.find(
    (d) => d.id === params.get('document') && (!params.has('direction') || d.direction === params.get('direction')),
  ) : undefined;
  const [pendingOnly, setPendingOnly] = useState(false);
  const search = documentSearch.trim().toLocaleLowerCase();
  const visibleDocuments = section === 'documents' && !selected && workspace
    ? workspace.documents.filter(d =>
        (!pendingOnly || needsReview(d)) &&
        [d.number, d.sourceNumber, d.clientName].some(value => value?.toLocaleLowerCase().includes(search)))
    : [];
  const effective = workspace?.profile?.effectiveFrom;
  const savedReceipt = selected?.metadata?.receivedDate || selected?.receivedDate;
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
    !!proposal || atRegistration || metadata.deduction === 'partial' || !!metadata.assetKind;
  const approvalYear = Number(profile.effectiveFrom.slice(0, 4)) + 1;
  const showApproval = profile.status === 'payer' && profile.frequency === 'quarterly' &&
    availableFilingPeriods(profile).some((p) => p.startsWith(approvalYear + '-'));
  const registered = profile.status !== 'nonpayer';
  const savedProfile = workspace?.profile ?? blankProfile;
  // Prefilled details are suggestions. For nonpayers only the status can change.
  const dirty = section === 'profile' && !!workspace && (
    profile.status !== savedProfile.status ||
    (savedProfile.status === 'payer') !== workspace.vatPayer ||
    (registered && (
      profile.quarterlyApprovalYear !== savedProfile.quarterlyApprovalYear ||
      (Object.keys(blankProfile) as (keyof FilingProfile)[]).some(
        key => profile[key] !== (savedProfile[key] ?? blankProfile[key]),
      )
    ))
  );
  function flatTaxNotice() {
    const { status, effectiveFrom } = profile;
    if (!effectiveFrom) return t('flatTax.date');
    const availability = flatTaxAvailability({ vatFilingStatus: status, vatFilingEffectiveFrom: effectiveFrom });
    if (availability === 'blocked') return t('flatTax.stop');
    return t(effectiveFrom.endsWith('-01-01') ? 'flatTax.january' : 'flatTax.transition', {
      year: effectiveFrom.slice(0, 4),
    });
  }
  const endpoint = '/vat-filings';
  const reportError = (e: unknown) => {
    const key = e instanceof Error ? e.message : 'vat_service_failed';
    setError(
      t(`errors.${key}`, { defaultValue: t('errors.vat_service_failed') }),
    );
  };
  async function load() {
    const revision = ++loadRevision.current;
    const [data, history, codes] = await Promise.all([
      api.get(`${endpoint}/workspace`),
      api.get(`${endpoint}/versions`),
      api.get(`${endpoint}/code-lists`),
    ]);
    // A duplicate initial load must not erase a proposal after consuming the route state.
    if (revision !== loadRevision.current) return;
    setWorkspace(data);
    setProfile(initialProfile(data));
    setVersions(history);
    setSavedDetail(null);
    setLists(codes);
    setPeriod((current) => {
      const requested = current || params.get('period') || '';
      return availableFilingPeriods(data.profile).includes(requested)
        ? requested
        : initialFilingPeriod(data.profile);
    });
  }
  useEffect(() => {
    void load().catch(reportError);
  }, []);
  // Initialize before the editor becomes interactive; a passive effect can
  // overwrite a first edit made immediately after the document appears.
  useLayoutEffect(() => {
    setProposal(null);
    setConfirmed(false);
    if (!selected) return;
    const previous = {
      ...emptyMetadata,
      taxPoint: selected.deliveryDate || selected.issueDate,
      vatId: selected.clientVatId,
      ...selected.metadata,
      ...(selected.direction === 'received' && {
        receivedDate: savedReceipt || selected.issueDate || '',
      }),
      ...(selected.metadata?.registrationDate !== effective && {
        registrationClaim: undefined,
        registrationDate: undefined,
      }),
    };
    setBuckets(selected.buckets);
    const incoming = handoff.current;
    if (selected.direction === 'received' && incoming?.expenseId === selected.id && incoming.suggestion) {
      setProposal({ previous, buckets: selected.buckets });
      setMetadata(suggestedMetadata(incoming.suggestion, selected, previous));
      // Consume the handoff so opening the same URL again uses the saved review.
      handoff.current = null;
      setParams(params, { replace: true, state: null });
    } else {
      setMetadata(previous);
    }
  }, [selected, effective, savedReceipt]);

  useEffect(() => {
    if (!proposal || !claiming) return;
    setMetadata(m => ({
      ...m,
      claimPeriod: suggestedPeriod(m, workspace?.profile),
      registrationClaim: atRegistration ? registrationOption(m.taxPoint, effective) || undefined : undefined,
    }));
  }, [proposal, claiming, atRegistration, effective, metadata.taxPoint, metadata.receivedDate,
    metadata.classification, workspace?.profile]);

  function applySuggestion(ai: VatSuggestion, breakdown: FilingDocument['buckets'] | null) {
    if (!selected) return;
    setConfirmed(false);
    setProposal({ previous: metadata, buckets });
    const next = suggestedMetadata(ai, selected, metadata);
    // Keep an unsaved receipt correction already made in this editor.
    if (metadata.receivedDate !== (savedReceipt || selected.issueDate)) next.receivedDate = metadata.receivedDate;
    setMetadata(next);
    if (breakdown?.length && buckets.length <= 1) setBuckets(breakdown);
  }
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
      const updated = await updateVersion(version, op, submittedOn);
      if (op === 'delete') {
        setVersions(current => current.filter(v => v.id !== version.id));
      } else {
        setVersions(current => current.map(v => v.id === version.id ? { ...v, ...updated } : v));
      }
      setSavedDetail(null);
      toast.success(t('history.success.' + op));
    });
  }

  const choose = (value: string, id?: string) => {
    setError('');
    setSavedDetail(null);
    setParams({ section: value, ...(period ? { period } : {}), ...(id ? { document: id } : {}) });
  };
  function updateProfile(name: keyof FilingProfile, value: string) {
    setProfile(previous => {
      const updated = { ...previous, [name]: value };
      if (['effectiveFrom', 'status', 'frequency', 'vatId'].includes(name) && value !== previous[name])
        delete updated.quarterlyApprovalYear;
      return updated;
    });
  }
  const profileSelect = (name: 'status' | 'personType' | 'frequency', values: string[]) => (
    <label className="label">
      {t(`fields.${name}`)}
      <select
        className="input mt-1 min-w-0"
        value={profile[name]}
        onChange={(e) => updateProfile(name, e.target.value)}
      >
        {values.map(value => (
          <option key={value} value={value}>{t(`options.${value}`)}</option>
        ))}
      </select>
    </label>
  );
  const field = (name: keyof FilingProfile, inputType = 'text') => (
    <label className="label" key={name}>
      {t(`fields.${name}`)}
      <input
        className="input mt-1 min-w-0"
        type={inputType}
        maxLength={name === 'houseOrientation' ? 4 : 150}
        required={name === 'effectiveFrom'}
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
        required={!!proposal && (name === 'taxPoint' || name === 'receivedDate')}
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
  return (
    <div className="max-w-6xl mx-auto space-y-5 pb-24">
      <VatNavigation section={section} busy={busy} choose={choose} tabs={tabs} />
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
              const next = registered ? profile : { ...blankProfile, ...savedProfile, status: profile.status };
              await api.put(`${endpoint}/profile`, {
                ...next,
                quarterlyApprovalYear: showApproval && profile.quarterlyApprovalYear === approvalYear
                  ? approvalYear : undefined,
              });
              await load();
              await refreshUser();
              if (
                next.frequency !== workspace.profile?.frequency ||
                next.effectiveFrom !== workspace.profile?.effectiveFrom
              )
                setPeriod(initialFilingPeriod(next));
              if (params.get('returnTo') === 'overview' && registered)
                choose('overview');
              toast.success(t('saved'));
            });
          }}
        >
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {profileSelect('status', ['nonpayer', 'payer', 'identified'])}
            {registered && field('effectiveFrom', 'date')}
            {registered && profileSelect('frequency', ['monthly', 'quarterly'])}
          </div>
          {user?.pausalniDanEnabled && profile.status === 'payer' && (
            <p className="rounded-xl bg-accent-tint p-3 text-sm text-text" role="status">
              {flatTaxNotice()}
            </p>
          )}
          {registered && (
            <>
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
              {profile.vatId &&
                profile.vatId.replace(/\s/g, '').toUpperCase() !== workspace.profileDefaults?.vatId && (
                  <p className="rounded-xl bg-accent-tint p-3 text-sm text-text" role="status">
                    {t('companyVatMismatch')}{' '}
                    <Link className="text-accent-link underline" to="/profile/company">{t('openProfile')}</Link>
                  </p>
                )}
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {profileSelect('personType', ['individual', 'legal'])}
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
            </>
          )}
          <StickySaveBar
            show={dirty}
            saving={busy}
            saveLabel={t('save')}
            savingLabel={t('saving')}
            message={t('unsaved')}
            discardLabel={t('discard')}
            onDiscard={() => setProfile(initialProfile(workspace))}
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
          onChange={event => {
            if (event.target.name !== 'aiConfirmed') setConfirmed(false);
          }}
          onSubmit={(e) => {
            e.preventDefault();
            if (proposal && (!confirmed || metadata.deduction === 'unknown' || !metadata.receivedDate || !metadata.taxPoint)) return;
            void action(async () => {
              await api.put(
                `${endpoint}/documents/${selected.direction}/${selected.id}`,
                {
                  ...metadata,
                  ...(proposal && metadata.deduction === 'full' && { calculateDeduction: true }),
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
              if (params.get('returnTo') === 'overview') choose('overview');
              else await load();
              toast.success(t('saved'));
            });
          }}
        >
          <div className="flex flex-wrap justify-between gap-3">
            <h2 className="font-semibold">
              {selected.number} · {selected.clientName}
            </h2>
            <Link
              className="text-accent-link underline"
              to={`/${selected.direction === 'issued' ? 'invoices' : 'expenses'}/${selected.id}`}
            >
              {t('openDocument')}
            </Link>
          </div>
          <p className="text-sm text-text-muted">
            {t('metadataHint')}{' '}
            {formatCurrency(selected.total, selected.currency)}
          </p>
          {selected.direction === 'received' && selected.hasFile && !proposal && (
            <VatAiImport key={selected.id} document={selected} busy={busy} action={action} onImport={applySuggestion} />
          )}
          {proposal && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-accent-tint p-3">
              <div className="space-y-1 text-sm">
                <h3 className="font-semibold text-accent-link">{t('ai.title')}</h3>
                <p className="text-text-secondary">{t('ai.hint')}</p>
                {metadata.vatId && selected.clientVatId && metadata.vatId !== selected.clientVatId &&
                  <p className="text-danger">{t('ai.supplierMismatch', { vatId: selected.clientVatId })}</p>}
              </div>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => {
                setMetadata(proposal.previous);
                setBuckets(proposal.buckets);
                setProposal(null);
                setConfirmed(false);
              }}>{t('ai.discard')}</button>
            </div>
          )}
          <fieldset disabled={busy} className="min-w-0 space-y-5">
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
                <div>
                  {metaField('receivedDate', 'date')}
                  {!proposal && !savedReceipt && metadata.receivedDate === selected.issueDate &&
                    <p className="mt-1 text-xs text-text-secondary">{t('ai.legacyReceipt')}</p>}
                  {proposal && !metadata.receivedDate &&
                    <p className="mt-1 text-xs text-text-secondary">{t('ai.missingReceipt')}</p>}
                  {((selected.receivedDate && selected.receivedDate !== metadata.receivedDate) ||
                    (proposal && !metadata.receivedDate && selected.issueDate)) && (
                    <button type="button" className="mt-1 py-1 text-left text-xs text-accent-link underline"
                      onClick={() => {
                        setConfirmed(false);
                        setMetadata({ ...metadata, receivedDate: selected.receivedDate || selected.issueDate });
                      }}>
                      {selected.receivedDate
                        ? t('ai.useExpenseDate', { date: formatDate(selected.receivedDate + 'T00:00:00') })
                        : t('ai.sameAsIssue')}
                    </button>
                  )}
                </div>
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
                          required={!!proposal}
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
                      setConfirmed(false);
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
              {!proposal && selected.metadata &&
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
            <ExpenseVatEditor buckets={buckets} onChange={value => { setConfirmed(false); setBuckets(value); }} />
          )}
          <p className="text-sm text-text-muted">{t('scope')}</p>
          {proposal && <label className="flex items-start gap-2 text-sm text-text">
            <input type="checkbox" name="aiConfirmed" className="mt-0.5 size-4 shrink-0 accent-accent" required
              disabled={metadata.deduction === 'unknown'} checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
            {t(atRegistration ? 'ai.confirmRegistration' : 'ai.confirm')}
          </label>}
          </fieldset>
          <button className="btn btn-primary" disabled={busy || (!!proposal && !confirmed)}>
            {t(busy ? 'saving' : 'saveReview')}
          </button>
        </form>
      )}
      {workspace && section === 'overview' && (
        workspace.profile && workspace.profile.status !== 'nonpayer' && period
          ? <VatDashboard profile={workspace.profile} period={period} onPeriodChange={next => {
              setPeriod(next);
              setParams({ section: 'overview', period: next }, { replace: true });
            }} />
          : <div className="card text-sm">
              <p>{t(workspace.profile ? 'noPeriods' : 'issues.profile_required')}</p>
              <button className="btn btn-secondary mt-2" onClick={() => choose('profile')}>{t('editTaxpayer')}</button>
            </div>
      )}
      {workspace && section === 'versions' && (
        <section className="space-y-3">
          <VatVersions
            versions={versions}
            busy={busy}
            onReview={hasOverview ? () => choose('overview') : undefined}
            onClearDetail={() => setSavedDetail(null)}
            onInspect={v => void action(async () => {
              setSavedDetail(await api.get(`${endpoint}/versions/${v.id}`));
            })}
            onDownload={v => void downloadVersion(v.id, v.filing_type, v.period)}
            onChange={changeVersion}
          />
          {savedDetail && <SavedReview savedDetail={savedDetail} />}
        </section>
      )}
    </div>
  );
}
