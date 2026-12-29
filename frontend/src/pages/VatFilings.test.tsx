import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import VatFilings from './VatFilings';
import { api } from '../utils/api';
import i18n from '../i18n/i18n';
const extractExpense = vi.hoisted(() => vi.fn());
let registration: Record<string, unknown>;
const refreshUser = vi.fn();
vi.mock('../context/AIContext', () => ({ useAI: () => ({ aiStatus: { available: true }, extractExpense }) }));
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: registration, refreshUser }),
}));
vi.mock('../utils/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), download: vi.fn() },
}));
const returnForm = {
  type: 'DPHDP3', applicable: true, reason: 'return_obligation', blocked: false,
  previousId: null, previousSubmittedOn: null, changed: null, changes: null, canReplace: false,
};
function periodData(period: string) {
  return {
    period, from: period === '2027-01' ? '2027-01-15' : '2026-08-01', to: period === '2027-01' ? '2027-01-31' : '2026-08-31',
    deadline: '2026-09-25', snapshotHash: 'checked', payable: 21, outputVat: 21, deduction: 0, excess: 0,
    drafts: 0, excludedDocuments: 0, hasFilingBlockers: false,
    forms: [returnForm, ...['DPHKH1', 'DPHSHV'].map(type => ({ ...returnForm, type, applicable: false, reason: 'no_activity' }))],
    issues: [], rows: { 1: { base: 100, tax: 21, documents: [] } }, statement: [], reconciliation: [],
    documents: [], versions: [],
  };
}
afterEach(() => vi.useRealTimers());
beforeEach(async () => {
  vi.resetAllMocks();
  registration = { vatPayer: true };
  await i18n.changeLanguage('en');
  vi.mocked(api.get).mockImplementation(async (endpoint) =>
    endpoint.endsWith('/workspace')
      ? { profile: null, vatPayer: registration.vatPayer, documents: [] }
      : endpoint.endsWith('/code-lists')
        ? { offices: [], branches: [], countries: [] }
        : [],
  );
});

it.each([
  ['', null],
  ['?section=overview&period=2026-08', 'nonpayer'],
  ['?section=documents&document=e1', null],
  ['?section=versions', 'nonpayer'],
] as const)('limits a nonpayer without filing history to setup at /vat-filings%s', async (query, status) => {
  registration = { vatPayer: false, vatFilingStatus: status };
  vi.mocked(api.get).mockResolvedValueOnce({
    vatPayer: false,
    profile: status && { status, frequency: 'monthly', effectiveFrom: '' },
    documents: [{ id: 'e1', number: 'E1', direction: 'received' }],
  });
  render(<MemoryRouter initialEntries={['/vat-filings' + query]}><VatFilings /></MemoryRouter>);
  expect(await screen.findByLabelText('VAT status')).toHaveValue('nonpayer');
  expect(screen.queryByLabelText('VAT status effective from')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  expect(screen.queryByRole('navigation', { name: 'VAT filings' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Transaction classification')).not.toBeInTheDocument();
  expect(api.get).not.toHaveBeenCalledWith(expect.stringContaining('/period?'));
});

it('keeps suggested filing details hidden and clean until a nonpayer selects a registration', async () => {
  registration = { vatPayer: false };
  vi.mocked(api.get).mockResolvedValueOnce({
    vatPayer: false, profile: null, documents: [],
    profileDefaults: { status: 'nonpayer', firstName: 'Jana' },
  });
  render(<MemoryRouter initialEntries={['/vat-filings?section=profile']}><VatFilings /></MemoryRouter>);
  const status = await screen.findByLabelText('VAT status');
  expect(screen.queryByLabelText('First name')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  fireEvent.change(status, { target: { value: 'payer' } });
  expect(screen.getByLabelText('First name')).toHaveValue('Jana');
  expect(screen.queryByText(/flat tax income limit/)).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Eva' } });
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(status).toHaveValue('nonpayer');
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  fireEvent.change(status, { target: { value: 'identified' } });
  expect(screen.getByLabelText('First name')).toHaveValue('Jana');
  fireEvent.change(screen.getByLabelText('VAT status effective from'), { target: { value: '2027-01-01' } });
  fireEvent.change(status, { target: { value: 'nonpayer' } });
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  expect(api.put).not.toHaveBeenCalled();
});

it('saves a change to nonpayer without applying edits hidden by the status switch', async () => {
  vi.mocked(api.get).mockResolvedValueOnce({
    vatPayer: true, documents: [],
    profile: { status: 'payer', frequency: 'monthly', effectiveFrom: '2026-03-01', firstName: 'Jana' },
  });
  render(<MemoryRouter initialEntries={['/vat-filings?section=profile']}><VatFilings /></MemoryRouter>);
  fireEvent.change(await screen.findByLabelText('First name'), { target: { value: 'Eva' } });
  fireEvent.change(screen.getByLabelText('VAT status'), { target: { value: 'nonpayer' } });
  expect(screen.queryByLabelText('First name')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(refreshUser).toHaveBeenCalledOnce());
  expect(api.put).toHaveBeenCalledWith('/vat-filings/profile', expect.objectContaining({
    status: 'nonpayer', firstName: 'Jana',
  }));
});

it('previews the effect of the VAT registration date on existing flat tax tracking', async () => {
  vi.setSystemTime(new Date('2026-09-10T12:00:00Z'));
  registration = { vatPayer: false, pausalniDanEnabled: true };
  render(<MemoryRouter initialEntries={['/vat-filings?section=profile']}><VatFilings /></MemoryRouter>);
  const status = await screen.findByLabelText('VAT status');
  fireEvent.change(status, { target: { value: 'payer' } });
  expect(screen.getByRole('status')).toHaveTextContent(/Enter the effective registration date/);
  const date = screen.getByLabelText('VAT status effective from');
  fireEvent.change(date, { target: { value: '2027-01-01' } });
  expect(screen.getByRole('status')).toHaveTextContent(/stop tracking.*1 January 2027/);
  fireEvent.change(date, { target: { value: '2027-04-01' } });
  expect(screen.getByRole('status')).toHaveTextContent(/keep tracking.*31 December 2027/);
  fireEvent.change(date, { target: { value: '2026-09-10' } });
  expect(screen.getByRole('status')).toHaveTextContent(/keep tracking.*31 December 2026/);
  for (const value of ['2026-01-01', '2025-11-15']) {
    fireEvent.change(date, { target: { value } });
    expect(screen.getByRole('status')).toHaveTextContent(/stop tracking.*when you save/);
  }
  fireEvent.change(status, { target: { value: 'identified' } });
  expect(screen.queryByText(/flat tax income limit/)).not.toBeInTheDocument();
});

it.each(['payer', 'identified'])('unlocks the workspace after saving registration as %s', async status => {
  const effectiveFrom = '2027-01-15';
  registration = { vatPayer: false };
  const { rerender } = render(<VatFilings />, {
    wrapper: ({ children }) => <MemoryRouter initialEntries={['/vat-filings?section=profile']}>{children}</MemoryRouter>,
  });
  fireEvent.change(await screen.findByLabelText('VAT status'), { target: { value: status } });
  fireEvent.change(screen.getByLabelText('VAT status effective from'), { target: { value: effectiveFrom } });
  expect(screen.queryByRole('button', { name: 'Documents' })).not.toBeInTheDocument();
  vi.mocked(api.get).mockResolvedValueOnce({
    vatPayer: status === 'payer', profile: { status, frequency: 'monthly', effectiveFrom }, documents: [],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(refreshUser).toHaveBeenCalledOnce());
  expect(api.put).toHaveBeenCalledWith('/vat-filings/profile', expect.objectContaining({ status, effectiveFrom }));
  registration = { vatPayer: false, vatFilingStatus: status, vatFilingEffectiveFrom: effectiveFrom, vatFilingFrequency: 'monthly' };
  rerender(<VatFilings />);
  expect(screen.getByRole('button', { name: 'Overview' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Documents' }));
  expect(screen.getByRole('searchbox')).toBeVisible();
});

async function selectPeriod(label: string, year: string) {
  fireEvent.click(await screen.findByRole('button', { name: year }));
  fireEvent.click(screen.getByRole('radio', { name: `${label} ${year}` }));
}

function renderReview(effectiveFrom: string, frequency = 'monthly', overrides: object = {}) {
  vi.mocked(api.get).mockImplementation(async path => {
    if (path.endsWith('/workspace')) return {
      profile: { status: 'payer', frequency, effectiveFrom }, vatPayer: true, documents: [],
    };
    if (path.endsWith('/code-lists')) return { offices: [], branches: [], countries: [] };
    if (path.includes('/period?')) return { ...periodData(path.split('=')[1]), ...overrides };
    return [];
  });
  render(
    <MemoryRouter initialEntries={['/vat-filings?section=review']}>
      <VatFilings />
    </MemoryRouter>,
  );
}

it('opens a dashboard link on the requested supported return period', async () => {
  vi.mocked(api.get).mockResolvedValueOnce({
    profile: { status: 'payer', frequency: 'monthly', effectiveFrom: '2026-03-01' },
    vatPayer: true, documents: [],
  });
  render(<MemoryRouter initialEntries={['/vat-filings?section=review&period=2026-04']}><VatFilings /></MemoryRouter>);
  expect(await screen.findByRole('radio', { name: 'April 2026' })).toBeChecked();
});

it('shows only the registered year and previews partial dates only on the return', async () => {
  await i18n.changeLanguage('cs');
  renderReview('2027-01-15');
  const january = await screen.findByRole('radio', { name: 'Leden 2027' });
  expect(
    screen.queryByRole('button', { name: '2026' }),
  ).not.toBeInTheDocument();
  fireEvent.click(january);
  expect(january).toBeChecked();
  expect(screen.getByText('První přiznání')).toBeInTheDocument();
  expect(screen.getByText('15. 1. 2027 – 31. 1. 2027')).toBeInTheDocument();
  expect(screen.queryByLabelText('Formulář')).not.toBeInTheDocument();
  for (const button of await screen.findAllByRole('button', { name: 'Proč?' })) {
    fireEvent.click(button);
    expect(screen.getAllByText('1. 1. 2027 – 31. 1. 2027').length).toBeGreaterThan(0);
    expect(screen.queryByText('První přiznání')).not.toBeInTheDocument();
  }
  fireEvent.click(screen.getByRole('radio', { name: 'Únor 2027' }));
  expect(screen.getByText('1. 2. 2027 – 28. 2. 2027')).toBeInTheDocument();
  expect(screen.queryByText('První přiznání')).not.toBeInTheDocument();
});

it('keeps the selected month across years and falls back to the registration month', async () => {
  renderReview('2026-07-14');
  await selectPeriod('March', '2027');
  fireEvent.click(screen.getByRole('button', { name: '2026' }));
  expect(screen.getByRole('radio', { name: 'March 2026' })).toBeDisabled();
  expect(screen.getByRole('radio', { name: 'July 2026' })).toBeChecked();
  expect(screen.getByText('7/14/2026 – 7/31/2026')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '2027' }));
  expect(screen.getByRole('radio', { name: 'July 2027' })).toBeChecked();
});

it('automatically checks the selected quarter and clears the result on a year change', async () => {
  renderReview('2025-01-01', 'quarterly');
  await selectPeriod('Q2', '2027');
  expect(screen.getAllByRole('radio')).toHaveLength(4);
  expect(screen.getByText('4/1/2027 – 6/30/2027')).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Review form' }));
  const save = await screen.findByRole('button', { name: 'Save new version and download XML' });
  expect(api.get).toHaveBeenCalledWith('/vat-filings/period?period=2027-Q2');
  expect(api.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '2026' }));
  expect(save).not.toBeInTheDocument();
  expect(screen.getByRole('radio', { name: 'Q2 2026' })).toBeChecked();
});

it('offers a profile correction instead of calculating before a future registration', async () => {
  renderReview('2028-01-01');
  const edit = await screen.findByRole('button', {
    name: 'Edit taxpayer details',
  });
  expect(api.get).not.toHaveBeenCalledWith(expect.stringContaining('/period?'));
  expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  fireEvent.click(edit);
  expect(await screen.findByLabelText('First name')).toBeInTheDocument();
  expect(api.post).not.toHaveBeenCalled();
});

it('shows a shared problem once, with a direct route back to the same period and no XML action', async () => {
  renderReview('2026-01-01', 'monthly', {
    forms: periodData('2026-08').forms.map(f => ({ ...f, blocked: true })),
    issues: [{ severity: 'blocker', code: 'review_document', documentId: 'i1', types: ['DPHDP3', 'DPHKH1', 'DPHSHV'] }],
    documents: [{ id: 'i1', number: 'INV-123', direction: 'issued' }],
  });
  await selectPeriod('August', '2026');
  expect(await screen.findByRole('link', { name: 'INV-123' })).toHaveAttribute('href',
    '/vat-filings?section=documents&document=i1&direction=issued&period=2026-08&returnTo=overview');
  expect(screen.getAllByText('Undetermined')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Review form' }));
  expect(screen.queryByRole('button', { name: 'Save new version and download XML' })).not.toBeInTheDocument();
});

it('creates an original from the selected period hash and keeps the downloaded version a draft', async () => {
  vi.mocked(api.post).mockResolvedValueOnce({ ...draft, id: 'v1' });
  renderReview('2026-01-01');
  await selectPeriod('August', '2026');
  fireEvent.click(await screen.findByRole('button', { name: 'Review form' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save new version and download XML' }));
  expect(await screen.findByRole('button', { name: 'Mark as submitted' })).toBeVisible();
  expect(api.post).toHaveBeenCalledWith('/vat-filings/versions', {
    period: '2026-08', type: 'DPHDP3', mode: 'original', previousId: null, snapshotHash: 'checked',
  });
  expect(api.download).toHaveBeenCalledWith('/vat-filings/versions/v1/xml', 'DPHDP3-2026-08.xml');
  expect(screen.queryByText('Submitted')).not.toBeInTheDocument();
});

it('keeps saved XML available to a former payer without reopening document review', async () => {
  registration = { vatPayer: false, vatFilingStatus: 'nonpayer' };
  vi.mocked(api.get).mockImplementation(async (endpoint) =>
    endpoint.endsWith('/workspace')
      ? { profile: { status: 'nonpayer', frequency: 'monthly', effectiveFrom: '' }, vatPayer: false, documents: [] }
      : endpoint.endsWith('/code-lists')
        ? { offices: [], branches: [], countries: [] }
        : [
            {
              id: 'v1',
              period: '2026-08',
              filing_type: 'DPHDP3',
              filing_mode: 'original',
              schema_version: '03.01.03',
              created_at: '2026-09-08',
            },
          ],
  );
  render(
    <MemoryRouter initialEntries={['/vat-filings?section=profile']}>
      <VatFilings />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Saved versions' }));
  expect(screen.queryByRole('button', { name: 'Documents' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Overview' })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Download XML' }));
  await waitFor(() =>
    expect(api.download).toHaveBeenCalledWith(
      '/vat-filings/versions/v1/xml',
      expect.any(String),
    ),
  );
  expect(api.post).not.toHaveBeenCalled();
});
const draft = {
  id: 'draft-id', period: '2026-08', filing_type: 'DPHDP3', filing_mode: 'original',
  schema_version: '03.01.03', created_at: '2024-12-31T23:15:00Z', status: 'draft', submitted_on: null,
};

it('can retry a failed XML download from the committed draft without creating another version', async () => {
  vi.mocked(api.post).mockResolvedValueOnce(draft);
  vi.mocked(api.download).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
  renderReview('2026-01-01');
  await selectPeriod('August', '2026');
  fireEvent.click(await screen.findByRole('button', { name: 'Review form' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Save new version and download XML' }));
  expect(await screen.findByText('Draft')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('The download failed');
  fireEvent.click(screen.getByRole('button', { name: 'Download XML' }));
  await waitFor(() => expect(api.download).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.download).mock.calls.map(([url]) => url)).toEqual([
    '/vat-filings/versions/draft-id/xml', '/vat-filings/versions/draft-id/xml',
  ]);
  expect(api.post).toHaveBeenCalledTimes(1);
});

function openHistory(versions: object[] = [draft]) {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  vi.mocked(api.get).mockImplementation(async path => {
    if (path.endsWith('/versions')) return versions;
    if (path.endsWith('/workspace')) return { profile: null, documents: [], vatPayer: true };
    return { offices: [], branches: [], countries: [] };
  });
  render(<MemoryRouter initialEntries={['/vat-filings?section=versions']}><VatFilings /></MemoryRouter>);
}

it('records a submission date manually, removes deletion and preserves submission when archived and restored', async () => {
  openHistory();
  vi.mocked(api.post)
    .mockResolvedValueOnce({ status: 'submitted', submitted_on: '2025-01-02' })
    .mockResolvedValueOnce({ status: 'archived', submitted_on: '2025-01-02' })
    .mockResolvedValueOnce({ status: 'submitted', submitted_on: '2025-01-02' });
  fireEvent.click(await screen.findByRole('button', { name: 'Mark as submitted' }));
  const dialog = within(screen.getByRole('dialog'));
  const date = dialog.getByLabelText('Submission date');
  expect(date).toHaveAttribute('min', '2025-01-01');
  expect(date).toHaveAttribute('max');
  fireEvent.change(date, { target: { value: '2025-01-02' } });
  expect(api.post).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: 'Confirm submission' }));
  expect(await screen.findByText('Submitted')).toBeVisible();
  expect(api.post).toHaveBeenCalledWith('/vat-filings/versions/draft-id/mark-submitted', { submittedOn: '2025-01-02' });
  expect(screen.queryByRole('button', { name: 'Delete draft' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  expect(await screen.findByText('All saved versions are in the archive.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Archive (1)' }));
  expect(screen.getByText('Archived')).toBeVisible();
  expect(screen.getByText(/Submitted on/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Delete draft' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
  expect(await screen.findByText('The archive is empty.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Active (1)' }));
  expect(screen.getByText('Submitted')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Delete draft' })).not.toBeInTheDocument();
  expect(api.post).toHaveBeenNthCalledWith(2, '/vat-filings/versions/draft-id/archive', {});
  expect(api.post).toHaveBeenNthCalledWith(3, '/vat-filings/versions/draft-id/restore', {});
  expect(api.download).not.toHaveBeenCalled();
});

it('hides archived drafts by default, allows XML download there and requires restoring before deletion', async () => {
  openHistory([{ ...draft, status: 'archived' }]);
  fireEvent.click(await screen.findByRole('button', { name: 'Archive (1)' }));
  expect(screen.queryByRole('button', { name: 'Delete draft' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Mark as submitted' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Download XML' }));
  await waitFor(() => expect(api.download).toHaveBeenCalledWith('/vat-filings/versions/draft-id/xml', expect.any(String)));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Restore' })).toBeEnabled());
  vi.mocked(api.post).mockResolvedValueOnce(draft);
  fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Active (1)' }));
  expect(screen.getByRole('button', { name: 'Delete draft' })).toBeVisible();
});

it('cancels the deletion dialog and only deletes the selected draft after confirmation', async () => {
  await i18n.changeLanguage('cs');
  openHistory([draft, { ...draft, id: 'other', period: '2026-09' }]);
  const [remove] = await screen.findAllByRole('button', { name: 'Smazat koncept' });
  fireEvent.click(remove);
  expect(screen.getByRole('dialog')).toHaveTextContent('2026-08');
  fireEvent.click(screen.getByRole('button', { name: 'Zrušit' }));
  expect(api.delete).not.toHaveBeenCalled();
  fireEvent.click(remove);
  vi.mocked(api.delete).mockResolvedValueOnce(null);
  fireEvent.click(screen.getByRole('button', { name: 'Trvale smazat' }));
  await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
  expect(screen.getByRole('article')).toHaveTextContent('2026-09');
  expect(api.delete).toHaveBeenCalledExactlyOnceWith('/vat-filings/versions/draft-id', { confirm: true });
});

it('keeps the record and offers a reload on a concurrent submission', async () => {
  openHistory();
  vi.mocked(api.delete).mockRejectedValueOnce(new Error('version_state'));
  fireEvent.click(await screen.findByRole('button', { name: 'Delete draft' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The version status changed');
  expect(screen.getByRole('article')).toHaveTextContent('2026-08');
  expect(screen.getByRole('button', { name: 'Reload current data' })).toBeEnabled();
});

it('identifies the submitted comparison, shows removed documents and downloads that exact version', async () => {
  renderReview('2026-01-01', 'monthly', {
    forms: [{
      ...returnForm, previousId: 'submitted-id', previousSubmittedOn: '2026-09-10', changed: true,
      changes: { profile: true, documents: ['missing'], removed: [{ id: 'missing', number: 'INV-123' }] },
    }, ...periodData('2026-08').forms.slice(1)],
    versions: [{ ...draft, status: 'archived', submitted_on: '2026-09-10' }],
  });
  await selectPeriod('August', '2026');
  fireEvent.click(await screen.findByRole('button', { name: 'Details and versions' }));
  expect(screen.queryByText('More options')).not.toBeInTheDocument();
  expect(await screen.findByText(/Comparison with the last version submitted on/)).toBeVisible();
  expect(screen.getByText(/Document INV-123/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Download last submitted XML' }));
  await waitFor(() => expect(api.download).toHaveBeenCalledWith('/vat-filings/versions/submitted-id/xml', expect.any(String)));
});

it('renders Czech labels and allows URL navigation to the taxpayer form', async () => {
  await i18n.changeLanguage('cs');
  registration = { vatPayer: false, pausalniDanEnabled: true };
  render(
    <MemoryRouter initialEntries={['/vat-filings?section=profile']}>
      <VatFilings />
    </MemoryRouter>,
  );
  fireEvent.change(await screen.findByLabelText('Registrace k DPH'), { target: { value: 'payer' } });
  expect(screen.getByLabelText('Zdaňovací období')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent(/limit paušální daně/);
});

it('saves tax dates entered by native date-picker input events', async () => {
  vi.mocked(api.get).mockImplementation(async (endpoint) =>
    endpoint.endsWith('/workspace')
      ? {
          profile: null,
          vatPayer: true,
          documents: [
            {
              id: 'e1',
              direction: 'received',
              number: 'E1',
              clientName: 'Supplier',
              currency: 'CZK',
              total: 121,
              buckets: [{ rate: 21, base: 100, tax: 21 }],
              fingerprint: 'current',
              issueDate: '2026-08-01',
              metadata: null,
            },
          ],
        }
      : endpoint.endsWith('/code-lists')
        ? { offices: [], branches: [], countries: [] }
        : [],
  );
  render(
    <MemoryRouter
      initialEntries={['/vat-filings?section=documents&document=e1']}
    >
      <VatFilings />
    </MemoryRouter>,
  );
  const received = await screen.findByLabelText('Document receipt date');
  expect(received).toHaveValue('2026-08-01');
  fireEvent.input(received, { target: { value: '2026-08-02' } });
  fireEvent.input(screen.getByLabelText('Tax point / duty to declare date'), {
    target: { value: '2026-08-01' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Save reviewed tax data' }),
  );
  await waitFor(() =>
    expect(api.put).toHaveBeenCalledWith(
      '/vat-filings/documents/received/e1',
      expect.objectContaining({
        receivedDate: '2026-08-02',
        taxPoint: '2026-08-01',
        fingerprint: 'current',
      }),
    ),
  );
});

it('filters stale and unresolved reviews even after their tax metadata has been saved', async () => {
  const item = { direction: 'received', clientName: 'Shop', fingerprint: 'v2' };
  const reviewed = { classification: 'domestic', deduction: 'none', reviewedFingerprint: 'v2' };
  vi.mocked(api.get).mockResolvedValueOnce({
    profile: null, vatPayer: true, documents: [
      { ...item, id: '1', number: 'Done', metadata: reviewed },
      { ...item, id: '2', number: 'Stale', metadata: { ...reviewed, reviewedFingerprint: 'v1' } },
      { ...item, id: '3', number: 'Pending', metadata: { ...reviewed, deduction: 'unknown' } },
      { ...item, id: '4', number: 'Special', metadata: { ...reviewed, classification: 'unsupported' } },
    ],
  });
  render(<MemoryRouter initialEntries={['/vat-filings?section=documents']}><VatFilings /></MemoryRouter>);
  expect(await screen.findAllByText('Reviewed')).toHaveLength(1);
  fireEvent.click(screen.getByRole('checkbox', { name: /Only documents needing review/ }));
  expect(screen.queryByText(/Done ·/)).not.toBeInTheDocument();
  expect(screen.getAllByText(/· Shop/)).toHaveLength(3);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'special' } });
  expect(screen.getAllByText(/· Shop/)).toHaveLength(1);
});

it('can resynchronize a legacy payer flag by saving the unchanged registration', async () => {
  vi.mocked(api.get).mockResolvedValueOnce({
    profile: { status: 'payer', frequency: 'monthly', effectiveFrom: '2026-09-01' },
    documents: [], vatPayer: false,
  });
  render(<MemoryRouter initialEntries={['/vat-filings?section=profile']}><VatFilings /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith(
    '/vat-filings/profile', expect.objectContaining({ status: 'payer' }),
  ));
});

it('asks for an explicit quarterly exception and saves it only for the year after registration', async () => {
  vi.mocked(api.get).mockResolvedValueOnce({
    profile: { status: 'payer', frequency: 'quarterly', effectiveFrom: '2026-09-01' },
    documents: [], vatPayer: true,
  });
  render(<MemoryRouter initialEntries={['/vat-filings?section=profile']}><VatFilings /></MemoryRouter>);
  const approval = await screen.findByRole('checkbox', { name: /approved quarterly filing.*2027/ });
  expect(approval).not.toBeChecked();
  fireEvent.click(approval);
  fireEvent.change(screen.getByLabelText('VAT status effective from'), { target: { value: '2026-10-01' } });
  expect(approval).not.toBeChecked();
  fireEvent.click(approval);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith(
    '/vat-filings/profile', expect.objectContaining({ quarterlyApprovalYear: 2027 }),
  ));
});

it('opens first-time setup with existing user details and an enabled confirmation action', async () => {
  vi.mocked(api.get).mockImplementation(async (endpoint) =>
    endpoint.endsWith('/workspace')
      ? {
          profile: null,
          vatPayer: true,
          profileDefaults: {
            firstName: 'Jana',
            lastName: 'Nováková',
            vatId: 'CZ9001010007',
            email: 'jana@example.com',
            status: 'payer',
            street: 'Dlouhá',
            houseNumber: '123',
            houseOrientation: '4',
            postcode: '11000',
            city: 'Praha',
          },
          profileSourceAddress: 'Dlouhá 123/4, 110 00 Praha',
          documents: [],
        }
      : endpoint.endsWith('/code-lists')
        ? { offices: [], branches: [], countries: [] }
        : [],
  );
  render(
    <MemoryRouter>
      <VatFilings />
    </MemoryRouter>,
  );
  expect(await screen.findByLabelText('First name')).toHaveValue('Jana');
  expect(screen.getByLabelText('VAT ID including country prefix')).toHaveValue(
    'CZ9001010007',
  );
  expect(screen.getByLabelText('VAT status')).toHaveValue('payer');
  expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  expect(api.put).not.toHaveBeenCalled();
});
it.each([false, true])('saves edited expense buckets and classification together (immediate first edit: %s)', async (immediateFirstEdit) => {
  vi.mocked(api.get).mockImplementation(async (endpoint) =>
    endpoint.endsWith('/workspace')
      ? {
          profile: null,
          vatPayer: true,
          documents: [
            {
              id: 'e1',
              direction: 'received',
              number: 'E1',
              clientName: 'Supplier',
              currency: 'CZK',
              total: 121,
              buckets: [{ rate: 21, base: 100, tax: 21 }],
              fingerprint: 'current',
              issueDate: '2026-08-01',
              metadata: null,
            },
          ],
        }
      : endpoint.endsWith('/code-lists')
        ? { offices: [], branches: [], countries: [] }
        : [],
  );
  // Exercise the first interactive DOM commit, before passive effects can reset
  // editor state. The ordinary case below keeps the existing user-flow coverage.
  const observer = new MutationObserver(() => {
    const input = screen.queryByLabelText('Transaction classification');
    if (input) {
      observer.disconnect();
      fireEvent.change(input, { target: { value: 'domestic' } });
    }
  });
  if (immediateFirstEdit) {
    observer.observe(document.body, { childList: true, subtree: true });
  }
  let classification: HTMLElement;
  try {
    render(
      <MemoryRouter
        initialEntries={['/vat-filings?section=documents&document=e1']}
      >
        <VatFilings />
      </MemoryRouter>,
    );
    classification = await screen.findByLabelText('Transaction classification');
  } finally {
    observer.disconnect();
  }
  if (!immediateFirstEdit) {
    fireEvent.change(classification, { target: { value: 'domestic' } });
  }
  fireEvent.change(screen.getByLabelText('Rate % 1'), {
    target: { value: '12' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Save reviewed tax data' }),
  );
  await waitFor(() =>
    expect(api.put).toHaveBeenCalledWith(
      '/vat-filings/documents/received/e1',
      expect.objectContaining({
        classification: 'domestic',
        buckets: [{ rate: 12, base: 100, tax: 21 }],
        fingerprint: 'current',
      }),
    ),
  );
  expect(api.put).toHaveBeenCalledTimes(1);
});
it('lets a failed workspace load recover without a blank screen', async () => {
  vi.mocked(api.get).mockRejectedValueOnce(new Error('vat_service_failed'));
  render(
    <MemoryRouter>
      <VatFilings />
    </MemoryRouter>,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Reload current data' }),
  );
  expect(await screen.findByLabelText('First name')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('confirms §79 eligibility, fixes the claim month and clears hidden fields for no deduction', async () => {
  vi.mocked(api.get).mockImplementation(async (endpoint) =>
    endpoint.endsWith('/workspace')
      ? {
          profile: {
            status: 'payer',
            frequency: 'monthly',
            effectiveFrom: '2027-01-15',
          },
          vatPayer: true,
          documents: [
            {
              id: 'e1',
              direction: 'received',
              number: 'E1',
              clientName: 'Supplier',
              currency: 'CZK',
              total: 121,
              buckets: [{ rate: 21, base: 100, tax: 21 }],
              fingerprint: 'current',
              issueDate: '2026-12-01',
              metadata: {
                classification: 'domestic',
                country: 'CZ',
                receivedDate: '2026-12-02',
              },
            },
          ],
        }
      : endpoint.endsWith('/code-lists')
        ? { offices: [], branches: [], countries: [] }
        : [],
  );
  render(
    <MemoryRouter
      initialEntries={['/vat-filings?section=documents&document=e1']}
    >
      <VatFilings />
    </MemoryRouter>,
  );
  const decision = await screen.findByLabelText('Deduction decision');
  const change = (element: HTMLElement, value: string) =>
    fireEvent.change(element, { target: { value } });
  change(decision, 'partial');
  const registration = screen.getByLabelText(/I confirm business property/);
  expect(registration).toBeRequired();
  expect(screen.queryByLabelText('Claim period')).not.toBeInTheDocument();
  expect(screen.getByText(/row 45 for 2027-01/)).toBeInTheDocument();
  change(registration, 'property');
  change(screen.getByLabelText(/Business use/), '75');
  change(screen.getByLabelText('Fixed asset (row 47)'), 'car');
  change(screen.getByLabelText('Date put into use'), '2026-12-15');
  fireEvent.click(
    screen.getByRole('button', { name: 'Save reviewed tax data' }),
  );
  await waitFor(() =>
    expect(api.put).toHaveBeenCalledWith(
      '/vat-filings/documents/received/e1',
      expect.objectContaining({
        deduction: 'partial',
        businessPercent: 75,
        registrationClaim: 'property',
        registrationDate: '2027-01-15',
        claimPeriod: '2027-01',
        assetKind: 'car',
        assetUseDate: '2026-12-15',
      }),
    ),
  );
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Save reviewed tax data' }),
    ).toBeEnabled(),
  );
  change(decision, 'partial');
  change(screen.getByLabelText(/Business use/), '50');
  change(screen.getByLabelText(/I confirm business property/), 'property');
  change(decision, 'none');
  fireEvent.click(
    screen.getByRole('button', { name: 'Save reviewed tax data' }),
  );
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.put).mock.calls[1][1]).toMatchObject({
    deduction: 'none',
    claimPeriod: '',
    deductibleTax: 0,
    registrationDate: undefined,
    registrationClaim: undefined,
    businessPercent: undefined,
  });
});

it('requires a new §79 confirmation when the registration date changes and retains full business use', async () => {
  await i18n.changeLanguage('cs');
  vi.mocked(api.get).mockImplementation(async (endpoint) =>
    endpoint.endsWith('/workspace')
      ? {
          profile: {
            status: 'payer',
            frequency: 'monthly',
            effectiveFrom: '2027-01-20',
          },
          vatPayer: true,
          documents: [
            {
              id: 'e1',
              direction: 'received',
              number: 'E1',
              clientName: 'Supplier',
              currency: 'CZK',
              total: 121,
              buckets: [{ rate: 21, base: 100, tax: 21 }],
              fingerprint: 'current',
              issueDate: '2026-12-01',
              metadata: {
                classification: 'domestic',
                country: 'CZ',
                receivedDate: '2026-12-02',
                reviewedFingerprint: 'current',
                deduction: 'full',
                assetKind: 'car',
                assetUseDate: '2026-12-15',
                registrationClaim: 'property',
                deductibleTax: 16.8,
                claimPeriod: '2027-01',
                registrationDate: '2027-01-15',
              },
            },
          ],
        }
      : endpoint.endsWith('/code-lists')
        ? { offices: [], branches: [], countries: [] }
        : [],
  );
  render(
    <MemoryRouter
      initialEntries={['/vat-filings?section=documents&document=e1']}
    >
      <VatFilings />
    </MemoryRouter>,
  );
  const confirmation = await screen.findByLabelText(
    /Potvrzuji obchodní majetek/,
  );
  expect(confirmation).toBeInvalid();
  expect(
    screen.queryByText(/Poslední uložený odpočet/),
  ).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/Podíl využití/)).not.toBeInTheDocument();
  const save = screen.getByRole('button', {
    name: 'Uložit zkontrolované údaje',
  });
  fireEvent.click(save);
  expect(api.put).not.toHaveBeenCalled();
  fireEvent.change(confirmation, { target: { value: 'property' } });
  fireEvent.click(save);
  await waitFor(() =>
    expect(api.put).toHaveBeenCalledWith(
      '/vat-filings/documents/received/e1',
      expect.objectContaining({
        deduction: 'full',
        registrationClaim: 'property',
        registrationDate: '2027-01-20',
        assetKind: 'car',
        assetUseDate: '2026-12-15',
        claimPeriod: '2027-01',
      }),
    ),
  );
});

it('shows the reviewed first return dates and distinguishes the deduction from the asset value', async () => {
  renderReview('2027-01-15', 'monthly', {
    rows: {
      45: { base: 0, tax: 168000, documents: [] },
      47: { base: 1000000, tax: 210000, documents: [] },
    },
  });
  fireEvent.click(await screen.findByRole('radio', { name: 'January 2027' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Review form' }));
  expect(
    await screen.findByText('Partial return from 1/15/2027 to 1/31/2027'),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('row', { name: /45.*registration/i }),
  ).toHaveTextContent('168,000');
  expect(screen.getByRole('row', { name: /47.*asset/i })).toHaveTextContent(
    '210,000',
  );
});

it('requires confirmation for an inline expense decision and refreshes the same period', async () => {
  renderReview('2026-01-01', 'monthly', {
    forms: periodData('2026-08').forms.map(f => ({ ...f, blocked: true })),
    issues: [{ code: 'review_document', severity: 'blocker', documentId: 'n1', direction: 'received' }],
    documents: [{ id: 'n1', direction: 'received', number: 'N1', purchase: {
      supplier: 'Supplier', sourceNumber: '123', vatId: 'CZ00000027', taxPoint: '2026-08-03', receivedDate: '2026-08-05',
      tax: 210, total: 1210, fingerprint: 'source',
    } }],
  });
  await selectPeriod('August', '2026');
  fireEvent.click(await screen.findByText(/Decide on a deduction of/));
  const full = screen.getByRole('button', { name: /Full deduction · August 2026/ });
  fireEvent.click(full);
  expect(api.put).not.toHaveBeenCalled();
  const date = screen.getByLabelText('Document receipt date');
  expect(date).toHaveValue('2026-08-05');
  fireEvent.change(date, { target: { value: '2026-09-10' } });
  expect(full).toBeDisabled();
  fireEvent.change(date, { target: { value: '2026-08-04' } });
  fireEvent.click(screen.getByRole('checkbox', { name: /I confirm the details/ }));
  vi.mocked(api.get).mockResolvedValueOnce(periodData('2026-08'));
  fireEvent.click(full);
  await waitFor(() => expect(screen.queryByText(/Decide on a deduction of/)).not.toBeInTheDocument());
  expect(api.put).toHaveBeenCalledWith('/vat-filings/documents/received/n1', expect.objectContaining({
    deduction: 'full', claimPeriod: '2026-08', receivedDate: '2026-08-04', deductibleTax: 210,
    fingerprint: 'source', snapshotHash: 'checked', classification: 'domestic', vatId: 'CZ00000027',
  }));
  expect(api.get).toHaveBeenLastCalledWith('/vat-filings/period?period=2026-08');
});

function openReceivedDocument(overrides = {}, state?: object) {
  vi.mocked(api.get).mockImplementation(async path => {
    if (path === '/expenses/e1') return { fileData: 'eA==', fileMimeType: 'application/pdf', fileName: 'invoice.pdf' };
    if (path.endsWith('/workspace')) return {
      vatPayer: true, profile: { status: 'payer', frequency: 'monthly', effectiveFrom: '2026-01-01' },
      documents: [{
        id: 'e1', direction: 'received', number: 'E1', clientName: 'Supplier', clientVatId: '',
        currency: 'CZK', base: 100, tax: 21, total: 121, buckets: [{ rate: 21, base: 100, tax: 21 }],
        fingerprint: 'current', issueDate: '2026-08-01', receivedDate: '2026-08-05', metadata: null, ...overrides,
      }],
    };
    if (path.endsWith('/code-lists')) return { offices: [], branches: [], countries: [{ kod2: 'CZ', naz_zeme_c25: 'CZ' }] };
    return [];
  });
  render(<MemoryRouter initialEntries={[{ pathname: '/vat-filings', search: '?section=documents&document=e1', state }]}>
    <VatFilings />
  </MemoryRouter>);
}

const extracted = { supplierVatId: 'CZ00000027', supplierCountry: 'CZ', taxPoint: '2026-07-31',
  receivedDate: '2026-08-03', classification: 'domestic', documentKind: 'ordinary', amount: 100, total: 121 };

it('prefills from an existing attachment on request and keeps the receipt date from the expense', async () => {
  openReceivedDocument({ hasFile: true });
  const date = await screen.findByLabelText('Document receipt date');
  expect(date).toHaveValue('2026-08-05');
  expect(extractExpense).not.toHaveBeenCalled();
  extractExpense.mockResolvedValue(extracted);
  fireEvent.click(screen.getByRole('button', { name: 'Autofill from attachment with AI' }));
  await screen.findByText('AI VAT suggestion');
  expect(extractExpense).toHaveBeenCalledWith('eA==', 'application/pdf', 'invoice.pdf');
  expect(screen.getByLabelText('Tax point / duty to declare date')).toHaveValue('2026-07-31');
  expect(screen.getByLabelText('Deduction decision')).toHaveValue('unknown');
  expect(screen.getByRole('button', { name: 'Save reviewed tax data' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Deduction decision'), { target: { value: 'full' } });
  expect(screen.getByLabelText('Claim period')).toHaveValue('2026-08');
  expect(api.put).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox', { name: /I have checked the details/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Save reviewed tax data' }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith('/vat-filings/documents/received/e1', expect.objectContaining({
    taxPoint: '2026-07-31', receivedDate: '2026-08-05', vatId: 'CZ00000027', classification: 'domestic',
    deduction: 'full', claimPeriod: '2026-08', calculateDeduction: true, fingerprint: 'current',
  })));
  await waitFor(() => expect(screen.queryByText('AI VAT suggestion')).not.toBeInTheDocument());
});

it('preserves a reviewed date on handoff and restores the previous decision when discarded', async () => {
  openReceivedDocument({ metadata: { receivedDate: '2026-09-11', deduction: 'none' } },
    { expenseId: 'e1', suggestion: extracted });
  await screen.findByText('AI VAT suggestion');
  expect(screen.getByLabelText('Document receipt date')).toHaveValue('2026-09-11');
  fireEvent.click(screen.getByRole('button', { name: /Use the date from Expenses/ }));
  expect(screen.getByLabelText('Document receipt date')).toHaveValue('2026-08-05');
  expect(screen.getByLabelText('Deduction decision')).toHaveValue('unknown');
  fireEvent.click(screen.getByRole('button', { name: 'Discard suggestion' }));
  expect(screen.getByLabelText('Deduction decision')).toHaveValue('none');
  expect(api.put).not.toHaveBeenCalled();
  expect(extractExpense).not.toHaveBeenCalled();
});

it('rejects attachments whose totals disagree with the saved expense', async () => {
  openReceivedDocument({ hasFile: true });
  extractExpense.mockResolvedValue({ ...extracted, total: 120 });
  fireEvent.click(await screen.findByRole('button', { name: 'Autofill from attachment with AI' }));
  expect(await screen.findByText(/The attachment does not match/)).toBeVisible();
  expect(screen.getByLabelText('Document receipt date')).toHaveValue('2026-08-05');
  expect(screen.queryByText('AI VAT suggestion')).not.toBeInTheDocument();
  expect(api.put).not.toHaveBeenCalled();
});
