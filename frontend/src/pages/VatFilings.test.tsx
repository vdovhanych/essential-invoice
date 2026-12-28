import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import VatFilings from './VatFilings';
import { api } from '../utils/api';
import i18n from '../i18n/i18n';
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ refreshUser: async () => {} }),
}));
vi.mock('../utils/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), download: vi.fn() },
}));
const review = {
  period: '2026-08',
  type: 'DPHDP3',
  mode: 'original',
  applicable: true,
  reason: 'return_obligation',
  issues: [],
  rows: { 1: { base: 100, tax: 21, documents: [] } },
  statement: [],
  reconciliation: [],
  documents: [],
};
beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage('en');
  vi.mocked(api.get).mockImplementation(async (endpoint) =>
    endpoint.endsWith('/workspace')
      ? { profile: null, vatPayer: false, documents: [] }
      : endpoint.endsWith('/code-lists')
        ? { offices: [], branches: [], countries: [] }
        : [],
  );
});

async function selectPeriod(label: string, year: string) {
  fireEvent.click(await screen.findByRole('button', { name: year }));
  fireEvent.click(screen.getByRole('radio', { name: `${label} ${year}` }));
}

function renderReview(effectiveFrom: string, frequency = 'monthly') {
  vi.mocked(api.get).mockResolvedValueOnce({
    profile: { status: 'payer', frequency, effectiveFrom },
    vatPayer: true,
    documents: [],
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
  for (const type of ['DPHKH1', 'DPHSHV']) {
    fireEvent.change(screen.getByLabelText('Formulář'), {
      target: { value: type },
    });
    expect(screen.getByText('1. 1. 2027 – 31. 1. 2027')).toBeInTheDocument();
    expect(screen.queryByText('První přiznání')).not.toBeInTheDocument();
  }
  fireEvent.change(screen.getByLabelText('Formulář'), {
    target: { value: 'DPHDP3' },
  });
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

it('submits the selected calendar quarter and clears the result on a year change', async () => {
  vi.mocked(api.post).mockResolvedValue({
    review: { ...review, period: '2027-Q2' },
  });
  renderReview('2025-01-01', 'quarterly');
  await selectPeriod('Q2', '2027');
  expect(screen.getAllByRole('radio')).toHaveLength(4);
  expect(screen.getByText('4/1/2027 – 6/30/2027')).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole('button', { name: 'Calculate and validate' }),
  );
  const save = await screen.findByRole('button', {
    name: 'Save new version and download XML',
  });
  expect(api.post).toHaveBeenCalledWith('/vat-filings/review', {
    period: '2027-Q2',
    type: 'DPHDP3',
    mode: 'original',
  });
  fireEvent.click(screen.getByRole('button', { name: '2026' }));
  expect(save).not.toBeInTheDocument();
  expect(screen.getByRole('radio', { name: 'Q2 2026' })).toBeChecked();
});

it('offers a profile correction instead of calculating before a future registration', async () => {
  renderReview('2028-01-01');
  const edit = await screen.findByRole('button', {
    name: 'Edit taxpayer details',
  });
  expect(
    screen.getByRole('button', { name: 'Calculate and validate' }),
  ).toBeDisabled();
  expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  fireEvent.click(edit);
  expect(await screen.findByLabelText('First name')).toBeInTheDocument();
  expect(api.post).not.toHaveBeenCalled();
});

it('blocks downloads until the review passes and invalidates review when the period changes', async () => {
  vi.mocked(api.post).mockResolvedValue({
    review: {
      ...review,
      issues: [{ severity: 'blocker', code: 'profile_required' }],
    },
    snapshotHash: 'hash',
    previousId: null,
  });
  render(
    <MemoryRouter initialEntries={['/vat-filings?section=review']}>
      <VatFilings />
    </MemoryRouter>,
  );
  await selectPeriod('August', '2026');
  fireEvent.click(
    await screen.findByRole('button', { name: 'Calculate and validate' }),
  );
  expect(
    await screen.findByRole('button', {
      name: 'Save new version and download XML',
    }),
  ).toBeDisabled();
  fireEvent.click(screen.getByRole('radio', { name: 'September 2026' }));
  expect(
    screen.queryByRole('button', { name: 'Save new version and download XML' }),
  ).not.toBeInTheDocument();
});
it('creates a version from reviewed hash and downloads that version', async () => {
  vi.mocked(api.post)
    .mockResolvedValueOnce({
      review,
      snapshotHash: 'reviewed',
      previousId: null,
    })
    .mockResolvedValueOnce({ ...draft, id: 'v1' });
  render(
    <MemoryRouter initialEntries={['/vat-filings?section=review']}>
      <VatFilings />
    </MemoryRouter>,
  );
  // Download metadata must come from the reviewed snapshot, not the current form.
  await selectPeriod('September', '2026');
  fireEvent.click(
    await screen.findByRole('button', { name: 'Calculate and validate' }),
  );
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Save new version and download XML',
    }),
  );
  await waitFor(() =>
    expect(api.post).toHaveBeenCalledWith('/vat-filings/versions', {
      period: '2026-08',
      type: 'DPHDP3',
      mode: 'original',
      snapshotHash: 'reviewed',
    }),
  );
  expect(api.download).toHaveBeenCalledWith(
    '/vat-filings/versions/v1/xml',
    'DPHDP3-2026-08.xml',
  );
});
it('offers a saved version download without recalculating current documents', async () => {
  vi.mocked(api.get).mockImplementation(async (endpoint) =>
    endpoint.endsWith('/workspace')
      ? { profile: null, vatPayer: false, documents: [] }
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
    <MemoryRouter initialEntries={['/vat-filings?section=versions']}>
      <VatFilings />
    </MemoryRouter>,
  );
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
  vi.mocked(api.post)
    .mockResolvedValueOnce({ review, snapshotHash: 'checked', previousId: null })
    .mockResolvedValueOnce(draft);
  vi.mocked(api.download).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
  render(<MemoryRouter initialEntries={['/vat-filings?section=review']}><VatFilings /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Calculate and validate' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Save new version and download XML' }));
  expect(await screen.findByText('Draft')).toBeVisible();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Download XML' }));
  await waitFor(() => expect(api.download).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.download).mock.calls.map(([url]) => url)).toEqual([
    '/vat-filings/versions/draft-id/xml', '/vat-filings/versions/draft-id/xml',
  ]);
  expect(api.post).toHaveBeenCalledTimes(2);
});

function openHistory(versions: object[] = [draft]) {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  vi.mocked(api.get).mockImplementation(async path => {
    if (path.endsWith('/versions')) return versions;
    if (path.endsWith('/workspace')) return { profile: null, documents: [], vatPayer: false };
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
  vi.mocked(api.post).mockResolvedValue({
    review, previousId: 'submitted-id', previousSubmittedOn: '2026-09-10', changed: true,
    changes: { profile: true, documents: ['missing'], removed: [{ id: 'missing', number: 'INV-123' }] },
  });
  render(<MemoryRouter initialEntries={['/vat-filings?section=review']}><VatFilings /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Calculate and validate' }));
  expect(await screen.findByText(/Comparison with the last version submitted on/)).toBeVisible();
  expect(screen.getByText(/Document INV-123/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Download last submitted XML' }));
  await waitFor(() => expect(api.download).toHaveBeenCalledWith('/vat-filings/versions/submitted-id/xml', expect.any(String)));
});

it('renders Czech labels and allows URL navigation to the taxpayer form', async () => {
  await i18n.changeLanguage('cs');
  render(
    <MemoryRouter initialEntries={['/vat-filings?section=profile']}>
      <VatFilings />
    </MemoryRouter>,
  );
  expect(await screen.findByLabelText('Registrace k DPH')).toBeInTheDocument();
  expect(screen.getByLabelText('Zdaňovací období')).toBeInTheDocument();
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
    profile: null, vatPayer: false, documents: [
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
  vi.mocked(api.post).mockResolvedValue({
    review: {
      ...review,
      period: '2027-01',
      partialPeriod: { from: '2027-01-15', to: '2027-01-31' },
      rows: {
        45: { base: 0, tax: 168000, documents: [] },
        47: { base: 1000000, tax: 210000, documents: [] },
      },
    },
    snapshotHash: 'first-return',
    previousId: null,
  });
  render(
    <MemoryRouter initialEntries={['/vat-filings?section=review']}>
      <VatFilings />
    </MemoryRouter>,
  );
  await selectPeriod('January', '2027');
  fireEvent.click(
    screen.getByRole('button', { name: 'Calculate and validate' }),
  );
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
