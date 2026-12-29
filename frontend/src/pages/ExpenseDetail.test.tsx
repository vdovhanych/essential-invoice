import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { api } from '../utils/api';
import i18n from '../i18n/i18n';
import ExpenseDetail from './ExpenseDetail';

const auth = vi.hoisted(() => ({ user: { vatPayer: false } }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../utils/api', () => ({ api: { get: vi.fn() } }));

beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage('en');
  vi.mocked(api.get).mockImplementation(async path => path === '/expenses/e1' ? {
    id: 'e1', expenseNumber: 'E1', status: 'unpaid', currency: 'EUR', description: 'Office supplies',
    issueDate: '2026-09-01', dueDate: '2026-09-15', createdAt: '2026-09-01',
    amount: 100, vatAmount: 20.99, vatRate: 21, total: 120.99,
  } : { status: 'review', placements: [] });
});

it.each([false, true])('shows the recorded total, with VAT details only for VAT users (payer %s)', async vatPayer => {
  auth.user.vatPayer = vatPayer;
  render(
    <MemoryRouter initialEntries={['/expenses/e1']}>
      <Routes><Route path="/expenses/:id" element={<ExpenseDetail />} /></Routes>
    </MemoryRouter>,
  );
  expect(await screen.findByText('€120.99')).toBeVisible();
  expect(screen.getByText('Office supplies')).toBeVisible();
  if (vatPayer) {
    expect(screen.getByText('Tax base:')).toBeVisible();
    expect(screen.getByText('VAT (21%):')).toBeVisible();
    expect(api.get).toHaveBeenCalledWith('/vat-filings/documents/received/e1/placement');
  } else {
    expect(screen.queryByText('Tax base:')).not.toBeInTheDocument();
    expect(screen.queryByText('VAT (21%):')).not.toBeInTheDocument();
    expect(api.get).toHaveBeenCalledExactlyOnceWith('/expenses/e1');
  }
});
