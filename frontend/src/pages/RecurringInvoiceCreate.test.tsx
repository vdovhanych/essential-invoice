import { expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import RecurringInvoiceCreate from './RecurringInvoiceCreate';

const authUser = { vatPayer: false, vatFilingStatus: 'payer', vatFilingEffectiveFrom: '2099-01-15', companyDic: 'CZ12345678' };
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: authUser }) }));
vi.mock('../utils/api', () => ({
  api: { get: async (url: string) => url === '/clients' ? [] : { defaultVatRate: 21 } },
}));

it('hides VAT choices and the tax summary for a nonpayer', async () => {
  authUser.vatFilingStatus = 'nonpayer';
  render(<MemoryRouter><RecurringInvoiceCreate /></MemoryRouter>);
  expect(await screen.findByLabelText('Datum zahájení *')).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'DPH' })).not.toBeInTheDocument();
  expect(screen.queryByText(/DPH|Základ daně/)).not.toBeInTheDocument();
});

it('defaults the rate on the first scheduled date and warns when an explicit rate prevents auto-send', async () => {
  authUser.vatFilingStatus = 'payer';
  render(<MemoryRouter><RecurringInvoiceCreate /></MemoryRouter>);
  const start = await screen.findByLabelText('Datum zahájení *');
  fireEvent.change(start, { target: { value: '2099-01-01' } });
  expect(screen.getByText(/1\. 1\. 2099/)).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'DPH' })).not.toBeInTheDocument();
  const day = screen.getByLabelText('Den v měsíci *');
  fireEvent.change(day, { target: { value: '15' } });
  const vat = screen.getByRole('combobox', { name: 'DPH' });
  expect(vat).toHaveValue('21');
  fireEvent.change(vat, { target: { value: '12' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Odeslat klientovi automaticky' }));
  fireEvent.change(day, { target: { value: '14' } });
  expect(vat).toHaveValue('12');
  expect(screen.getByRole('alert')).toHaveTextContent('zůstane jako koncept');
});
