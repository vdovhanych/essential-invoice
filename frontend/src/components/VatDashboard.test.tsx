import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { api } from '../utils/api';
import { formatCurrency } from '../utils/format';
import i18n from '../i18n/i18n';
import VatFilings from '../pages/VatFilings';

const auth = vi.hoisted(() => ({ user: {} as Record<string, unknown> }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../utils/api', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), download: vi.fn() } }));
const payer = { id: 'test', vatPayer: true, vatFilingStatus: 'payer', vatFilingFrequency: 'monthly', vatFilingEffectiveFrom: '2027-01-15' };
const forms = [
  { type: 'DPHDP3', applicable: true }, { type: 'DPHKH1', applicable: true }, { type: 'DPHSHV', applicable: false },
];
const summary = { forms, versions: [], issues: [], statement: [], rows: {}, reconciliation: [], documents: [],
  deadline: '2027-03-25', snapshotHash: 'hash', period: '2027-02', from: '2027-02-01', to: '2027-02-28',
  outputVat: 2100, deduction: 3420, payable: 0, excess: 1320, excludedDocuments: 2, drafts: 1, hasFilingBlockers: false };
const january = { ...summary, from: '2027-01-15', to: '2027-01-31', period: '2027-01', deadline: '2027-02-25',
  excludedDocuments: 0, drafts: 0, payable: 500, deduction: 1600, excess: 0 };
const filed = { ...january, forms: [{ ...forms[0], previousId: 'v1' }, { ...forms[1], previousId: 'v2' }, forms[2]] };
const payment = { versionId: 'v1', submittedOn: '2027-02-01', payable: 500, paid: 0, remaining: 500, entries: [] };
const mount = (period = '') => render(<MemoryRouter initialEntries={['/vat-filings' + (period ? '?period=' + period : '')]}><VatFilings /></MemoryRouter>);

beforeEach(async () => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-31T23:15:00Z'));
  await i18n.changeLanguage('en');
  auth.user = { ...payer };
  vi.mocked(api.get).mockResolvedValue(summary);
});
afterEach(() => vi.useRealTimers());

it('opens the current Prague month after all applicable filings are confirmed and links the selected period', async () => {
  vi.mocked(api.get).mockResolvedValueOnce(filed);
  mount();
  expect(await screen.findByText(formatCurrency(1320), { normalizer: s => s })).toBeVisible();
  expect(api.get).toHaveBeenNthCalledWith(1, '/vat-filings/period?period=2027-01');
  expect(api.get).toHaveBeenNthCalledWith(2, '/vat-filings/period?period=2027-02');
  expect(screen.getByText('Estimated excess deduction')).toBeVisible();
  expect(screen.getByText('Incomplete estimate.')).toBeVisible();
  expect(screen.getByText(/Documents excluded pending review \(2\)/)).toBeVisible();
  expect(screen.getByText(/Excluded drafts \(1\)/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'New expense' })).toHaveAttribute('href', '/expenses/new');
  expect(screen.queryByRole('option', { name: 'December 2026' })).not.toBeInTheDocument();
  vi.mocked(api.get).mockResolvedValueOnce({ ...summary, period: '2027-01', from: '2027-01-15', to: '2027-01-31',
    payable: 500, deduction: 1600, excess: 0, excludedDocuments: 0 });
  fireEvent.click(screen.getByRole('radio', { name: 'January 2027' }));
  expect(await screen.findByText('Estimated VAT payable')).toBeVisible();
  expect(screen.getByText(formatCurrency(500), { normalizer: s => s })).toBeVisible();
  expect(screen.queryByText('Incomplete estimate.')).not.toBeInTheDocument();
  expect(screen.getByRole('radio', { name: 'January 2027' })).toBeChecked();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(screen.getAllByRole('article')).toHaveLength(3);
  expect(screen.queryByText('Period review')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Excel register' }));
  await waitFor(() => expect(api.download).toHaveBeenCalledWith(
    '/vat-filings/register.xlsx?period=2027-01&snapshotHash=hash&lang=en', 'DPH-2027-01.xlsx'));
});

it('ignores a stale response and lets the user retry a failed quarter without an incorrect zero', async () => {
  auth.user = { ...payer, vatFilingFrequency: 'quarterly', vatFilingEffectiveFrom: '2024-01-01' };
  let complete!: (value: unknown) => void;
  vi.mocked(api.get).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ ...summary, period: '2026-Q1', from: '2026-01-01', to: '2026-03-31' });
  mount();
  expect(api.get).toHaveBeenCalledWith('/vat-filings/period?period=2026-Q4');
  fireEvent.click(screen.getByRole('radio', { name: 'Q1 2026' }));
  const retry = await screen.findByRole('button', { name: 'Reload current data' });
  complete({ ...summary, period: '2027-Q1' });
  fireEvent.click(retry);
  await waitFor(() => expect(api.get).toHaveBeenCalledTimes(3));
  expect(await screen.findByText('Estimated excess deduction')).toBeVisible();
});

it('opens registration directly for a payer with no filing setup and does not request estimates', async () => {
  auth.user = { vatPayer: true };
  vi.mocked(api.get).mockImplementation(async path => {
    if (path.endsWith('/workspace')) return { profile: null, documents: [], vatPayer: true };
    if (path.endsWith('/code-lists')) return { offices: [], branches: [], countries: [] };
    return [];
  });
  mount();
  expect(await screen.findByLabelText('First name')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Overview' })).not.toBeInTheDocument();
  expect(api.get).not.toHaveBeenCalledWith(expect.stringContaining('/period'));
});

it('carries the same quarter from the overview into the document list and back', async () => {
  auth.user = { ...payer, vatFilingFrequency: 'quarterly', vatFilingEffectiveFrom: '2024-01-01' };
  vi.mocked(api.get).mockImplementation(async path => {
    if (path.endsWith('/workspace')) return {
      profile: { frequency: 'quarterly', effectiveFrom: '2024-01-01', status: 'payer' }, documents: [], vatPayer: true,
    };
    if (path.endsWith('/code-lists')) return { offices: [], branches: [], countries: [] };
    if (path.includes('/period')) return { ...summary, period: path.split('=')[1] };
    return [];
  });
  mount();
  expect(await screen.findByText('Estimated excess deduction')).toBeVisible();
  expect(api.get).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '2026' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Q3 2026' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Documents' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Overview' }));
  expect(await screen.findByRole('radio', { name: 'Q3 2026' })).toBeChecked();
});

it('offers a replacement only under more options for an eligible submitted form', async () => {
  vi.mocked(api.get).mockResolvedValue({
    ...summary, forms: [{ ...forms[0], previousId: 'base', previousSubmittedOn: '2027-02-01', canReplace: true }, ...forms.slice(1)],
    versions: [{ id: 'base', status: 'submitted', filing_type: 'DPHDP3', submitted_on: '2027-02-01',
      filing_mode: 'original', schema_version: '1', created_at: '2027-02-01', period: '2027-02' }],
  });
  mount('2027-02');
  fireEvent.click(await screen.findByRole('button', { name: 'Details and versions' }));
  expect(screen.queryByText('Save new version and download XML')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('More options'));
  vi.mocked(api.post).mockRejectedValueOnce(new Error('version_state'));
  fireEvent.click(screen.getByRole('button', { name: 'Save replacement and download XML' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The version status changed');
  expect(api.post).toHaveBeenCalledWith('/vat-filings/versions', {
    period: '2027-02', type: 'DPHDP3', mode: 'replacement', snapshotHash: 'hash', previousId: 'base',
  });
  expect(api.download).not.toHaveBeenCalled();
});

it('opens the last completed period with one click and withholds payment advice on an incomplete estimate', async () => {
  vi.mocked(api.get).mockResolvedValueOnce({ ...summary, payable: 500, excess: 0,
    forms: forms.map(form => ({ ...form, blocked: true })) })
    .mockResolvedValueOnce({ ...summary, period: '2027-01', to: '2027-01-31', from: '2027-01-15', deadline: '2027-02-25',
      payable: 500, excess: 0, excludedDocuments: 0 });
  mount('2027-02');
  const last = await screen.findByRole('button', { name: 'Last completed period · January 2027' });
  expect(screen.queryByText(/Estimated payment of/)).not.toBeInTheDocument();
  expect(screen.queryByText(/forms left to file/)).not.toBeInTheDocument();
  fireEvent.click(last);
  expect(await screen.findByText(/Estimated payment of/)).toBeVisible();
  expect(screen.getByText('2 forms left to file')).toBeVisible();
  expect(screen.getByRole('radio', { name: 'January 2027' })).toBeChecked();
  expect(screen.queryByRole('button', { name: /Last completed/ })).not.toBeInTheDocument();
});

it('flags an older XML and recomputes the outstanding filings only after explicit submission confirmation', async () => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  const draft = { id: 'my-draft', status: 'draft', filing_type: 'DPHDP3', filing_mode: 'original',
    schema_version: '1', created_at: '2027-02-01', period: '2027-02', matches_snapshot: false };
  vi.mocked(api.get).mockResolvedValueOnce({ ...summary, versions: [draft] })
    .mockResolvedValueOnce({ ...summary,
      forms: [{ ...forms[0], previousId: draft.id, previousSubmittedOn: '2027-02-01', changed: true,
        changes: { profile: false, documents: ['old-id'], removed: [{ id: 'old-id', number: 'FV-removed' }] } }, ...forms.slice(1)],
      versions: [{ ...draft, status: 'submitted', submitted_on: '2027-02-01' }] });
  mount('2027-02');
  fireEvent.click(await screen.findByRole('button', { name: 'Details and versions' }));
  expect(screen.getByText(/Account data has changed/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Save new version and download XML' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Mark as submitted' }));
  expect(api.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm submission' }));
  expect(await screen.findByText(/FV-removed/)).toBeVisible();
  expect(api.post).toHaveBeenCalledWith('/vat-filings/versions/my-draft/mark-submitted', { submittedOn: '2027-02-01' });
  expect(api.get).toHaveBeenCalledTimes(2);
  expect(screen.getByText('1 form left to file')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Save new version and download XML' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Mark as submitted' })).not.toBeInTheDocument();
});

it('returns from a linked document correction and rechecks the selected month rather than the current month', async () => {
  const invoice = { id: 'i1', direction: 'issued', number: 'FV-101', deliveryDate: '2027-01-21',
    currency: 'CZK', total: 1210, clientName: 'Customer', clientVatId: 'CZ00000027', fingerprint: 'source', buckets: [] };
  const january = { ...summary, from: '2027-01-15', to: '2027-01-31', period: '2027-01', deadline: '2027-02-25',
    documents: [invoice], excludedDocuments: 0 };
  vi.mocked(api.get).mockImplementation(async path => {
    if (path.endsWith('/workspace')) return {
      profile: { frequency: 'monthly', effectiveFrom: '2027-01-15', status: 'payer' }, documents: [invoice], vatPayer: true,
    };
    if (path.endsWith('/code-lists')) return { offices: [], branches: [], countries: [] };
    if (path.endsWith('/versions')) return [];
    return january;
  }).mockResolvedValueOnce({ ...january, forms: forms.map(f => ({ ...f, blocked: true })),
    issues: [{ code: 'review_document', severity: 'blocker', documentId: 'i1' }] });
  render(<MemoryRouter initialEntries={['/vat-filings?section=overview&period=2027-01']}><VatFilings /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('link', { name: 'FV-101' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Save reviewed tax data' }));
  expect(await screen.findByText('2 forms left to file')).toBeVisible();
  expect(api.put).toHaveBeenCalledWith('/vat-filings/documents/issued/i1', expect.objectContaining({ fingerprint: 'source' }));
  expect(api.get).toHaveBeenLastCalledWith('/vat-filings/period?period=2027-01');
  expect(screen.getByRole('radio', { name: 'January 2027' })).toBeChecked();
});

it.each([
  ['missing return', forms],
  ['missing statement', [{ ...forms[0], previousId: 'submitted' }, ...forms.slice(1)]],
  ['unresolved filing', [{ ...forms[0], previousId: 'submitted' }, { ...forms[1], applicable: false, blocked: true }, forms[2]]],
])('opens the last completed Prague month for a %s', async (_, result) => {
  vi.mocked(api.get).mockResolvedValueOnce({ ...january, forms: result });
  mount();
  expect(await screen.findByRole('radio', { name: 'January 2027' })).toBeChecked();
  expect(await screen.findByText('Estimated VAT payable')).toBeVisible();
  expect(api.get).toHaveBeenCalledExactlyOnceWith('/vat-filings/period?period=2027-01');
});

it('skips the previous month if no filing is needed and respects the registration boundary', async () => {
  auth.user = { ...payer, vatFilingStatus: 'identified', vatPayer: false };
  vi.mocked(api.get).mockResolvedValueOnce({ ...january, forms: forms.map(f => ({ ...f, applicable: false })) });
  const first = mount();
  expect(await screen.findByText('Estimated excess deduction')).toBeVisible();
  expect(screen.getByRole('radio', { name: 'February 2027' })).toBeChecked();
  first.unmount();
  vi.mocked(api.get).mockClear();
  auth.user = { ...payer, vatFilingEffectiveFrom: '2027-02-01' };
  mount();
  expect(await screen.findByText('Estimated excess deduction')).toBeVisible();
  expect(api.get).toHaveBeenCalledExactlyOnceWith('/vat-filings/period?period=2027-02');
});

it('keeps an unpaid submitted month reachable from the current period and uses the filed amount', async () => {
  const submitted = { ...filed, payment, payable: 7200 };
  vi.mocked(api.get).mockResolvedValueOnce(submitted)
    .mockResolvedValueOnce({ ...summary, outstanding: [{ period: january.period, remaining: 500, deadline: january.deadline }] })
    .mockResolvedValueOnce(submitted);
  mount();
  const link = await screen.findByRole('button', { name: /January 2027.*View payment/ });
  expect(screen.getByRole('radio', { name: 'February 2027' })).toBeChecked();
  fireEvent.click(link);
  expect(await screen.findByText('All forms submitted. VAT payment is still due.')).toBeVisible();
  expect(screen.getByRole('heading', { name: /Pay VAT/ })).toHaveTextContent('500');
  expect(screen.queryByText(/Estimated payment of/)).not.toBeInTheDocument();
});

it('records a payment on confirmation, refreshes the same filed month and allows a confirmed undo', async () => {
  const entry = { versionId: 'v1', paidOn: '2027-02-02', amount: 500 };
  vi.setSystemTime(new Date('2027-02-28T23:15:00Z'));
  const unpaid = { ...filed, payment };
  vi.mocked(api.get).mockResolvedValueOnce(unpaid).mockResolvedValueOnce({ ...filed,
    payment: { ...payment, remaining: 0, paid: 500, entries: [entry] } }).mockResolvedValueOnce(unpaid);
  mount('2027-01');
  fireEvent.click(await screen.findByRole('button', { name: 'Mark as paid' }));
  expect(screen.getByText(/Payment overdue/)).toBeVisible();
  const date = screen.getByLabelText('Payment date');
  expect(date).toHaveAttribute('max', '2027-03-01');
  fireEvent.change(date, { target: { value: '2027-03-02' } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm payment' }));
  expect(api.put).not.toHaveBeenCalled();
  fireEvent.change(date, { target: { value: entry.paidOn } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm payment' }));
  expect(await screen.findByRole('heading', { name: 'VAT paid' })).toBeVisible();
  expect(api.put).toHaveBeenCalledExactlyOnceWith('/vat-filings/payments/2027-01', entry);
  expect(screen.getByText(/Paid .* on 2\/2\/2027/)).toBeVisible();
  expect(screen.queryByText(/Payment overdue/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Undo payment record' }));
  expect(api.delete).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Remove payment record' }));
  expect(await screen.findByRole('button', { name: 'Mark as paid' })).toBeVisible();
  expect(api.delete).toHaveBeenCalledExactlyOnceWith('/vat-filings/payments/2027-01', { ...entry, confirm: true });
  expect(screen.getByRole('radio', { name: 'January 2027' })).toBeChecked();
});

it('shows only the remaining payment on a replacement and reports conflicting changes', async () => {
  const replacement = { ...payment, versionId: 'new', paid: 400, remaining: 100,
    entries: [{ versionId: 'v1', paidOn: '2027-02-01', amount: 400 }] };
  vi.mocked(api.get).mockResolvedValueOnce({ ...filed, payment: replacement });
  vi.mocked(api.put).mockRejectedValueOnce(new Error('payment_changed'));
  mount('2027-01');
  expect(await screen.findByRole('heading', { name: /Pay remaining VAT/ })).toHaveTextContent('100');
  fireEvent.click(screen.getByRole('button', { name: 'Mark as paid' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm payment' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The return or payment changed');
  expect(api.put).toHaveBeenCalledWith('/vat-filings/payments/2027-01', { versionId: 'new', amount: 100, paidOn: '2027-02-01' });
});

it('stays on the automatically selected period to pay after marking the last form as submitted', async () => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  vi.mocked(api.get).mockResolvedValueOnce({ ...filed, forms: [forms[0], ...filed.forms.slice(1)],
    versions: [{ id: 'v1', status: 'draft', filing_type: 'DPHDP3', filing_mode: 'original',
      schema_version: '1', created_at: '2027-02-01', period: '2027-01' }] })
    .mockResolvedValueOnce({ ...filed, payment });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Details and versions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mark as submitted' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm submission' }));
  expect(await screen.findByRole('button', { name: 'Mark as paid' })).toBeVisible();
  expect(screen.getByRole('radio', { name: 'January 2027' })).toBeChecked();
  expect(api.get).toHaveBeenLastCalledWith('/vat-filings/period?period=2027-01');
});

it('flags the excess after a lower replacement and offers no duplicate payment', async () => {
  vi.mocked(api.get).mockResolvedValueOnce({ ...filed, payment: { ...payment, payable: 300, paid: 500, remaining: 0,
    entries: [{ versionId: 'old', paidOn: '2027-02-01', amount: 500 }] } });
  mount('2027-01');
  expect(await screen.findByText(/Recorded payments exceed the latest return by/)).toHaveTextContent('200');
  expect(screen.queryByRole('button', { name: 'Mark as paid' })).not.toBeInTheDocument();
});
