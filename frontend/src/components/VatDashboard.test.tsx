import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { api } from '../utils/api';
import { formatCurrency } from '../utils/format';
import i18n from '../i18n/i18n';
import VatFilings from '../pages/VatFilings';

const auth = vi.hoisted(() => ({ user: {} as Record<string, unknown> }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../utils/api', () => ({ api: { get: vi.fn() } }));
const payer = { id: 'test', vatPayer: true, vatFilingStatus: 'payer', vatFilingFrequency: 'monthly', vatFilingEffectiveFrom: '2027-01-15' };
const summary = { period: '2027-02', from: '2027-02-01', to: '2027-02-28',
  outputVat: 2100, deduction: 3420, payable: 0, excess: 1320, excludedDocuments: 2, drafts: 1, hasFilingBlockers: false };
const mount = () => render(<MemoryRouter initialEntries={['/vat-filings']}><VatFilings /></MemoryRouter>);

beforeEach(async () => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-31T23:15:00Z'));
  await i18n.changeLanguage('en');
  auth.user = { ...payer };
  vi.mocked(api.get).mockResolvedValue(summary);
});
afterEach(() => vi.useRealTimers());

it('shows the current Prague month, reviewed totals and pending work and links the selected period', async () => {
  mount();
  expect(await screen.findByText(formatCurrency(1320), { normalizer: s => s })).toBeVisible();
  expect(api.get).toHaveBeenCalledWith('/vat-filings/summary?period=2027-02');
  expect(screen.getByText('Estimated excess deduction')).toBeVisible();
  expect(screen.getByText('Incomplete estimate.')).toBeVisible();
  expect(screen.getByText(/Documents excluded pending review \(2\)/)).toBeVisible();
  expect(screen.getByText(/Excluded drafts \(1\)/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'New expense' })).toHaveAttribute('href', '/expenses/new');
  expect(screen.queryByRole('option', { name: 'December 2026' })).not.toBeInTheDocument();
  vi.mocked(api.get).mockResolvedValueOnce({ ...summary, period: '2027-01', from: '2027-01-15', to: '2027-01-31',
    payable: 500, deduction: 1600, excess: 0, excludedDocuments: 0 });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '2027-01' } });
  expect(await screen.findByText('Estimated VAT payable')).toBeVisible();
  expect(screen.getByText(formatCurrency(500), { normalizer: s => s })).toBeVisible();
  expect(screen.queryByText('Incomplete estimate.')).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Review this period' })).toHaveAttribute('href', '/vat-filings?section=review&period=2027-01');
});

it('ignores a stale response and lets the user retry a failed quarter without an incorrect zero', async () => {
  auth.user = { ...payer, vatFilingFrequency: 'quarterly', vatFilingEffectiveFrom: '2024-01-01' };
  let complete!: (value: unknown) => void;
  vi.mocked(api.get).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ ...summary, period: '2026-Q4', from: '2026-10-01', to: '2026-12-31' });
  mount();
  expect(api.get).toHaveBeenCalledWith('/vat-filings/summary?period=2027-Q1');
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '2026-Q4' } });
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
  expect(api.get).not.toHaveBeenCalledWith(expect.stringContaining('/summary'));
});

it('carries the same quarter from the overview into filing review and back', async () => {
  auth.user = { ...payer, vatFilingFrequency: 'quarterly', vatFilingEffectiveFrom: '2024-01-01' };
  vi.mocked(api.get).mockImplementation(async path => {
    if (path.endsWith('/workspace')) return {
      profile: { frequency: 'quarterly', effectiveFrom: '2024-01-01', status: 'payer' }, documents: [], vatPayer: true,
    };
    if (path.endsWith('/code-lists')) return { offices: [], branches: [], countries: [] };
    if (path.includes('/summary')) return { ...summary, period: path.split('=')[1] };
    return [];
  });
  mount();
  expect(await screen.findByText('Estimated excess deduction')).toBeVisible();
  expect(api.get).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '2026-Q3' } });
  fireEvent.click(screen.getByRole('link', { name: 'Review this period' }));
  expect(await screen.findByRole('radio', { name: /3.*2026/ })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
  expect(await screen.findByRole('combobox')).toHaveValue('2026-Q3');
});
