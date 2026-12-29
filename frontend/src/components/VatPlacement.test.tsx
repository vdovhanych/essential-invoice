import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { api } from '../utils/api';
import i18n from '../i18n/i18n';
import VatPlacement from './VatPlacement';

const auth = vi.hoisted(() => ({ user: { vatPayer: true } }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../utils/api', () => ({ api: { get: vi.fn() } }));

beforeEach(async () => {
  vi.resetAllMocks();
  auth.user.vatPayer = true;
  await i18n.changeLanguage('cs');
});

it('links the exact deduction and asset periods to the overview', async () => {
  vi.mocked(api.get).mockResolvedValue({ status: 'included', placements: [
    { period: '2027-01', rows: ['47'], control: [], eu: [] },
    { period: '2027-02', rows: ['40', '41'], control: ['B2'], eu: [] },
  ] });
  render(<MemoryRouter><VatPlacement direction="received" id="e1" /></MemoryRouter>);
  expect(await screen.findByText('Ř. 40, 41')).toBeVisible();
  expect(screen.getByText('Oddíl B2')).toBeVisible();
  expect(screen.getByText('Ř. 47')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Únor 2027' })).toHaveAttribute('href', '/vat-filings?section=overview&period=2027-02');
  expect(screen.getByRole('link', { name: 'Zkontrolovat doklad' })).toHaveAttribute('href', '/vat-filings?section=documents&direction=received&document=e1');
  expect(api.get).toHaveBeenCalledWith('/vat-filings/documents/received/e1/placement');
});

it('distinguishes unresolved documents from excluded ones', async () => {
  vi.mocked(api.get).mockResolvedValue({ status: 'review', placements: [] });
  render(<MemoryRouter><VatPlacement direction="issued" id="i1" /></MemoryRouter>);
  expect(await screen.findByText(/Nejdřív zkontrolujte/)).toBeVisible();
  expect(screen.queryByText('Nezahrnuje se')).not.toBeInTheDocument();
});

it('never loads VAT information for a nonpayer', () => {
  auth.user.vatPayer = false;
  render(<MemoryRouter><VatPlacement direction="issued" id="i1" /></MemoryRouter>);
  expect(api.get).not.toHaveBeenCalled();
  expect(screen.queryByText('Členění DPH')).not.toBeInTheDocument();
});
