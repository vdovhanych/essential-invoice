import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import ExpenseCreate from './ExpenseCreate';

const mocks = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn(), extract: vi.fn(), useAuth: vi.fn() }));
vi.mock('../utils/api', () => ({ api: { get: mocks.get, put: mocks.put, post: mocks.post } }));
vi.mock('../context/AuthContext', () => ({ useAuth: mocks.useAuth }));
vi.mock('../context/AIContext', () => ({ useAI: () => ({ aiStatus: { available: true }, extractExpense: mocks.extract }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const singleBucket = [{ rate: 21, base: 100, tax: 20.99 }];
const mixedBuckets = [...singleBucket, { rate: 12, base: 50, tax: 6 }];
beforeEach(() => {
  vi.clearAllMocks();
  mocks.useAuth.mockReturnValue({ user: {
    vatPayer: true, vatFilingStatus: 'payer', vatFilingEffectiveFrom: '2026-01-15', vatFilingFrequency: 'monthly',
  } });
  mocks.put.mockResolvedValue({});
  mocks.post.mockResolvedValue({});
});
afterEach(cleanup);

function ReviewLocation() {
  const { search, state } = useLocation();
  return <><div>{search}</div><div data-testid="handoff">{JSON.stringify(state)}</div></>;
}

async function setup(overrides = {}, isEdit = true) {
  mocks.get.mockImplementation(async (url: string) => url === '/clients' ? [{ id: 'vendor', companyName: 'Supplier', dic: 'CZ00000027' }] : url === '/dashboard' ? {} : ({
    amount: 100, vatRate: 21, vatAmount: 20.99, vatBreakdown: singleBucket,
    issueDate: '2026-08-01', dueDate: '2026-08-15', currency: 'CZK',
    fileData: 'eA==', fileMimeType: 'application/pdf', fileName: 'receipt.pdf',
    ...overrides,
  }));
  const view = render(<MemoryRouter initialEntries={[isEdit ? '/expenses/e1/edit' : '/expenses/new']}>
    <Routes>
      <Route path="/expenses/:id/edit" element={<ExpenseCreate />} />
      <Route path="/expenses/new" element={<ExpenseCreate />} />
      <Route path="/vat-filings" element={<ReviewLocation />} />
      <Route path="/expenses" element={<div>Saved</div>} />
    </Routes>
  </MemoryRouter>);
  await screen.findByLabelText(/^create\.amount\.(taxBase|gross)$/);
  return view;
}

async function submit(view: ReturnType<typeof render>, isEdit = true) {
  fireEvent.submit(view.container.querySelector('form')!);
  const save = isEdit ? mocks.put : mocks.post;
  await waitFor(() => expect(save).toHaveBeenCalled());
  return save.mock.calls[0][1];
}

it.each([
  [{ amount: 200, vatRate: 12 }, { rate: 12, base: 200, tax: 24 }],
  [{ amount: 200 }, { rate: 21, base: 200, tax: 42 }],
  [{ vatRate: 0 }, { rate: 0, base: 100, tax: 0 }],
])('keeps extracted amounts and the submitted breakdown consistent: %j', async (extracted, expected) => {
  const view = await setup();
  mocks.extract.mockResolvedValue(extracted);
  fireEvent.click(screen.getByRole('button', { name: 'create.attachment.aiExtract' }));
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  const payload = await submit(view);
  expect(payload).toMatchObject({ amount: expected.base, vatRate: expected.rate, vatBreakdown: [expected] });
});

it.each([{ description: 'Extracted details' }, { amount: 100, vatRate: 21 }])('preserves supplier rounding when extraction does not change amounts: %j', async (extracted) => {
  const view = await setup();
  mocks.extract.mockResolvedValue(extracted);
  fireEvent.click(screen.getByRole('button', { name: 'create.attachment.aiExtract' }));
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  expect((await submit(view)).vatBreakdown).toEqual(singleBucket);
});

it('preserves mixed-rate financial data while extracting other details and explains why', async () => {
  const view = await setup({ amount: 150, vatAmount: 26.99, vatBreakdown: mixedBuckets });
  mocks.extract.mockResolvedValue({ amount: 200, vatRate: 21, currency: 'EUR', description: 'New details' });
  fireEvent.click(screen.getByRole('button', { name: 'create.attachment.aiExtract' }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('create.attachment.aiExtractMixedVatPreserved'));
  expect(await submit(view)).toMatchObject({ amount: 150, currency: 'CZK', vatBreakdown: mixedBuckets, description: 'New details' });
});

it('synchronizes the single bucket rate with the summary and saved rate', async () => {
  const view = await setup();
  fireEvent.change(screen.getByLabelText('rate 1'), { target: { value: '12' } });
  fireEvent.change(screen.getByLabelText('tax 1'), { target: { value: '12' } });
  expect(screen.getByLabelText('create.amount.vatRate')).toHaveValue('12');
  expect(await submit(view)).toMatchObject({ vatRate: 12, vatBreakdown: [{ rate: 12, base: 100, tax: 12 }] });
});

it('uses the recorded single bucket rate when loading a previously inconsistent expense', async () => {
  const view = await setup({ vatRate: 12 });
  expect(screen.getByLabelText('create.amount.vatRate')).toHaveValue('21');
  expect((await submit(view)).vatRate).toBe(21);
});

it('submits a consistent explicit bucket after reducing mixed rates and editing the amount', async () => {
  const view = await setup({ amount: 150, vatAmount: 26.99, vatBreakdown: mixedBuckets });
  fireEvent.click(screen.getAllByRole('button', { name: 'remove' })[0]);
  expect(screen.getByLabelText('create.amount.vatRate')).toHaveValue('12');
  fireEvent.change(screen.getByLabelText('create.amount.taxBase'), { target: { value: '200' } });
  expect(await submit(view)).toMatchObject({ amount: 200, vatRate: 12, vatBreakdown: [{ rate: 12, base: 200, tax: 24 }] });
});

it('creates an expense with the rate edited in its breakdown', async () => {
  const view = await setup({}, false);
  fireEvent.change(screen.getByLabelText('base 1'), { target: { value: '100' } });
  fireEvent.change(screen.getByLabelText('rate 1'), { target: { value: '12' } });
  fireEvent.change(screen.getByLabelText('tax 1'), { target: { value: '12' } });
  expect(await submit(view, false)).toMatchObject({ amount: 100, vatRate: 12, vatBreakdown: [{ rate: 12, base: 100, tax: 12 }] });
});

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

it('saves the entered total for a nonpayer without adding VAT or requesting a deduction', async () => {
  mocks.useAuth.mockReturnValue({ user: { vatPayer: false } });
  const view = await setup({}, false);
  expect(screen.queryByLabelText('create.amount.vatRate')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('fields.deduction')).not.toBeInTheDocument();
  expect(screen.getByLabelText('rate 1')).not.toBeVisible();
  change('create.amount.gross', '121.50');
  const payload = await submit(view, false);
  expect(payload).toMatchObject({
    amount: 121.5, vatRate: 0, vatBreakdown: [{ rate: 0, base: 121.5, tax: 0 }],
  });
  expect(payload).not.toHaveProperty('vatReview');
});

it('lets a nonpayer record supplier amounts before registration without losing rounding on collapse', async () => {
  mocks.useAuth.mockReturnValue({ user: { vatPayer: false, vatFilingStatus: 'nonpayer' } });
  const view = await setup({}, false);
  fireEvent.click(screen.getByText('create.amount.breakdown'));
  expect(screen.getByLabelText('rate 1')).toBeVisible();
  change('rate 1', '21');
  change('base 1', '100');
  change('tax 1', '20.99');
  fireEvent.click(screen.getByText('create.amount.breakdown'));
  expect(screen.getByLabelText('create.amount.gross')).toHaveValue(120.99);
  expect(screen.getByLabelText('create.amount.gross')).toHaveAttribute('readonly');
  expect(await submit(view, false)).toMatchObject({ amount: 100, vatRate: 21, vatBreakdown: singleBucket });
});

it('preserves stored mixed rates when a nonpayer edits a description', async () => {
  mocks.useAuth.mockReturnValue({ user: { vatPayer: false } });
  const view = await setup({ amount: 150, vatBreakdown: mixedBuckets, vatAmount: 26.99 });
  expect(screen.getByLabelText('create.amount.gross')).toHaveValue(176.99);
  expect(screen.getByLabelText('rate 1')).not.toBeVisible();
  fireEvent.change(screen.getByPlaceholderText('create.description.placeholder'), { target: { value: 'New' } });
  expect(await submit(view)).toMatchObject({ description: 'New', amount: 150, vatBreakdown: mixedBuckets });
});

it.each(['payer', 'identified'])('keeps supplier VAT entry for a scheduled %s', async vatFilingStatus => {
  mocks.useAuth.mockReturnValue({ user: {
    vatPayer: false, vatFilingStatus, vatFilingEffectiveFrom: '2027-01-01', vatFilingFrequency: 'monthly',
  } });
  await setup({}, false);
  expect(screen.getByLabelText('create.amount.vatRate')).toHaveValue('21');
  expect(screen.getByLabelText('create.amount.taxBase')).toBeVisible();
});

it('keeps new expenses unreviewed by default and discards a deferred claim', async () => {
  const view = await setup({}, false);
  change('create.amount.taxBase', '100');
  expect(screen.getByLabelText('fields.deduction')).toHaveValue('later');
  change('fields.deduction', 'full');
  change('fields.deduction', 'later');
  expect(await submit(view, false)).not.toHaveProperty('vatReview');
});

it('submits the decision with the expense, prefills supplier VAT ID and limits claim periods by receipt', async () => {
  const view = await setup({}, false);
  change('create.amount.taxBase', '1000');
  change('create.details.issueDate', '2026-07-31');
  change('create.details.supplierInvoiceNumber', 'F1');
  change('create.supplier.label', 'vendor');
  change('fields.deduction', 'partial');
  change('fields.taxPoint', '2026-07-30');
  change('fields.receivedDate', '2026-08-03');
  change('fields.businessPercent', '50');
  expect(screen.getByLabelText('fields.claimPeriod')).toHaveValue('2026-08');
  expect(screen.queryByRole('option', { name: 'July 2026' })).not.toBeInTheDocument();
  expect(screen.queryByRole('option', { name: 'January 2027' })).not.toBeInTheDocument();
  change('fields.claimPeriod', '2026-09');
  change('fields.assetKind', 'car');
  change('fields.assetUseDate', '2026-09-10');
  expect(await submit(view, false)).toMatchObject({
    deliveryDate: '2026-07-30',
    vatReview: { classification: 'domestic', vatId: 'CZ00000027', receivedDate: '2026-08-03',
      claimPeriod: '2026-09', deduction: 'partial', businessPercent: 50, assetKind: 'car', assetUseDate: '2026-09-10' },
  });
  expect(mocks.post).toHaveBeenCalledOnce();
  expect(mocks.put).not.toHaveBeenCalled();
});

it('clears a stale EUR tax rate on date change and retains the form on a rejected claim', async () => {
  const view = await setup({}, false);
  change('create.amount.taxBase', '1000');
  change('create.details.supplierInvoiceNumber', 'F2');
  change('create.details.currency', 'EUR');
  change('fields.deduction', 'full');
  change('fields.taxPoint', '2026-08-01');
  change('fields.receivedDate', '2026-08-02');
  change('fields.exchangeRate', '25');
  change('fields.taxPoint', '2026-07-31');
  expect(screen.getByLabelText('fields.exchangeRate')).toHaveValue(null);
  change('fields.exchangeRate', '24.5');
  mocks.post.mockRejectedValueOnce(Object.assign(new Error('cz_vat_required'), { status: 422 }));
  expect(await submit(view, false)).toMatchObject({
    vatReview: { exchangeRate: 24.5, exchangeRateSource: 'recorded', exchangeRateDate: '2026-07-31', deduction: 'full', claimPeriod: '2026-08' },
  });
  expect(await screen.findByRole('alert')).toHaveTextContent('issues.cz_vat_required');
  expect(screen.getByLabelText('create.amount.taxBase')).toHaveValue(1000);
  change('fields.deduction', 'nonpayer');
  expect(screen.queryByLabelText('fields.claimPeriod')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('fields.exchangeRate')).not.toBeInTheDocument();
});

it('keeps the confirmed CNB rate when an older lookup resolves after the tax point changes', async () => {
  const view = await setup({}, false);
  change('create.amount.taxBase', '1000');
  change('create.details.supplierInvoiceNumber', 'F3');
  change('create.details.currency', 'EUR');
  change('fields.deduction', 'full');
  change('fields.taxPoint', '2026-07-30');
  change('fields.receivedDate', '2026-08-02');
  let finish!: (value: unknown) => void;
  mocks.get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ rate: 24.95 });
  fireEvent.click(screen.getByRole('button', { name: 'expense.fetchRate' }));
  change('fields.taxPoint', '2026-07-31');
  fireEvent.click(screen.getByRole('button', { name: 'expense.fetchRate' }));
  await waitFor(() => expect(screen.getByLabelText('fields.exchangeRate')).toHaveValue(24.95));
  finish({ rate: 27 });
  await waitFor(() => expect(screen.getByLabelText('fields.exchangeRate')).toHaveValue(24.95));
  expect(await submit(view, false)).toMatchObject({
    vatReview: { exchangeRate: 24.95, exchangeRateSource: 'cnb', exchangeRateDate: '2026-07-31' },
  });
});

it('opens the newly created record for a special case without submitting a partial review', async () => {
  const view = await setup({}, false);
  mocks.post.mockResolvedValueOnce({ id: 'created' });
  change('create.amount.taxBase', '1000');
  change('fields.deduction', 'full');
  change('fields.deduction', 'advanced');
  expect(await submit(view, false)).not.toHaveProperty('vatReview');
  expect(await screen.findByText('?section=documents&document=created')).toBeVisible();
});

async function extractInvoice(overrides = {}) {
  const view = await setup({}, false);
  mocks.extract.mockResolvedValue({
    issueDate: '2026-08-01', taxPoint: '2026-07-31', receivedDate: '2026-08-03',
    supplierInvoiceNumber: '00042', supplierVatId: 'CZ00000027', supplierCountry: 'CZ',
    classification: 'domestic', documentKind: 'ordinary', currency: 'CZK', amount: 150,
    vatBreakdown: mixedBuckets, ...overrides,
  });
  const file = new File(['test'], 'invoice.pdf', { type: 'application/pdf' });
  fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [file] } });
  fireEvent.click(await screen.findByRole('button', { name: 'create.attachment.aiExtract' }));
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  return view;
}

it('shows a nonpayer the extracted total while saving the recorded supplier amounts', async () => {
  mocks.useAuth.mockReturnValue({ user: { vatPayer: false } });
  const view = await extractInvoice();
  expect(screen.queryByText('ai.title')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('fields.deduction')).not.toBeInTheDocument();
  expect(screen.getByLabelText('create.amount.gross')).toHaveValue(176.99);
  expect(screen.getByLabelText('create.amount.gross')).toHaveAttribute('readonly');
  const payload = await submit(view, false);
  expect(payload).toMatchObject({ amount: 150, vatBreakdown: mixedBuckets, receivedDate: '2026-08-03' });
  expect(payload).not.toHaveProperty('vatReview');
});

it('prefills a mixed-rate VAT proposal, requires a decision and revokes confirmation on edit', async () => {
  const view = await extractInvoice();
  expect(screen.getByText('ai.title')).toBeVisible();
  expect(screen.getByLabelText('fields.deduction')).toHaveValue('pending');
  expect(screen.getByLabelText('fields.taxPoint')).toHaveValue('2026-07-31');
  expect(screen.getByLabelText('fields.receivedDate')).toHaveValue('2026-08-03');
  expect(screen.getByLabelText('expense.supplierVatId')).toHaveValue('CZ00000027');
  expect(screen.getByLabelText('fields.claimPeriod')).toHaveValue('2026-08');
  const confirm = screen.getByRole('checkbox', { name: 'ai.confirm' });
  expect(confirm).toBeDisabled();
  fireEvent.submit(view.container.querySelector('form')!);
  expect(mocks.post).not.toHaveBeenCalled();
  change('fields.deduction', 'full');
  fireEvent.click(confirm);
  change('fields.receivedDate', '2026-09-01');
  expect(confirm).not.toBeChecked();
  fireEvent.submit(view.container.querySelector('form')!);
  expect(mocks.post).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  expect(await submit(view, false)).toMatchObject({
    issueDate: '2026-08-01', receivedDate: '2026-09-01', deliveryDate: '2026-07-31',
    vatBreakdown: mixedBuckets, amount: 150, supplierInvoiceNumber: '00042',
    vatReview: { vatId: 'CZ00000027', classification: 'domestic', receivedDate: '2026-09-01',
      claimPeriod: '2026-09', deduction: 'full' },
  });
});

it('does not silently equate a missing AI receipt date or DUZP with issue date', async () => {
  const view = await extractInvoice({ taxPoint: null, receivedDate: null });
  expect(screen.getByLabelText('fields.taxPoint')).toHaveValue('');
  expect(screen.getByLabelText('fields.receivedDate')).toHaveValue('');
  change('fields.deduction', 'later');
  const saved = await submit(view, false);
  expect(saved).toMatchObject({ receivedDate: null, issueDate: '2026-08-01' });
  expect(saved).not.toHaveProperty('vatReview');
  expect(saved).not.toHaveProperty('deliveryDate');
});

it('accepts a user-confirmed same-day receipt while keeping the tax point separate', async () => {
  const view = await extractInvoice({ receivedDate: null });
  fireEvent.click(screen.getByRole('button', { name: 'ai.sameAsIssue' }));
  change('fields.deduction', 'full');
  fireEvent.click(screen.getByRole('checkbox', { name: 'ai.confirm' }));
  expect(await submit(view, false)).toMatchObject({
    issueDate: '2026-08-01', deliveryDate: '2026-07-31', receivedDate: '2026-08-01',
    vatReview: { receivedDate: '2026-08-01' },
  });
});

it('suggests a registration claim and preserves the explicit commissioning date for a car', async () => {
  const view = await extractInvoice({ taxPoint: '2026-01-05', issueDate: '2026-01-06', receivedDate: '2026-01-07',
    assetKind: 'car', assetUseDate: '2026-01-09' });
  change('fields.deduction', 'full');
  expect(screen.getByLabelText('fields.registrationClaim')).toHaveValue('property');
  expect(screen.getByLabelText('fields.assetKind')).toHaveValue('car');
  expect(screen.getByLabelText('fields.assetUseDate')).toHaveValue('2026-01-09');
  fireEvent.click(screen.getByRole('checkbox', { name: 'ai.confirmRegistration' }));
  expect((await submit(view, false)).vatReview).toMatchObject({
    assetKind: 'car', assetUseDate: '2026-01-09', registrationClaim: 'property',
    registrationDate: '2026-01-15', claimPeriod: '2026-01', deduction: 'full',
  });
});

it('hands off a special regime without saving a review or sending the attachment in route state', async () => {
  mocks.post.mockResolvedValueOnce({ id: 'eu1' });
  const view = await extractInvoice({ supplierCountry: 'DE', supplierVatId: 'DE123456789', classification: 'eu_service' });
  expect(screen.getByLabelText('fields.deduction')).toHaveValue('advanced');
  expect(await submit(view, false)).not.toHaveProperty('vatReview');
  const state = JSON.parse((await screen.findByTestId('handoff')).textContent!);
  expect(state).toMatchObject({ expenseId: 'eu1', suggestion: { supplierVatId: 'DE123456789', classification: 'eu_service' } });
  expect(state.suggestion).not.toHaveProperty('fileData');
  expect(state.suggestion).not.toHaveProperty('deduction');
});
