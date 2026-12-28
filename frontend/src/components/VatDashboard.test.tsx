import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { api } from '../utils/api';
import { formatCurrency } from '../utils/format';
import i18n from '../i18n/i18n';
import VatDashboard from './VatDashboard';

const auth = vi.hoisted(() => ({ user: {} as Record<string, unknown> }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../utils/api', () => ({ api: { get: vi.fn() } }));
const payer = { id: 'test', vatPayer: true, vatFilingStatus: 'payer', vatFilingFrequency: 'monthly', vatFilingEffectiveFrom: '2027-01-15' };
const summary = { period: '2027-02', from: '2027-02-01', to: '2027-02-28',
  outputVat: 2100, deduction: 3420, payable: 0, excess: 1320, excludedDocuments: 2, drafts: 1, hasFilingBlockers: false };
const mount = () => render(<MemoryRouter><VatDashboard /></MemoryRouter>);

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

it('does not request VAT data for a nonpayer and offers setup to legacy payers', () => {
  auth.user = { vatPayer: false };
  const page = mount();
  expect(screen.queryByText('VAT overview')).not.toBeInTheDocument();
  auth.user = { vatPayer: true };
  page.rerender(<MemoryRouter><VatDashboard /></MemoryRouter>);
  expect(screen.getByRole('link')).toHaveAttribute('href', '/vat-filings?section=profile');
  expect(api.get).not.toHaveBeenCalled();
});
