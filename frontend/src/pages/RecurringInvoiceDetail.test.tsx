import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import RecurringInvoiceDetail from './RecurringInvoiceDetail';

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { vatPayer: false } }) }));
const get = vi.fn();
vi.mock('../utils/api', () => ({ api: { get: (url: string) => get(url) } }));

it.each(['standard', 'exempt'])('shows recorded exemptions but omits empty VAT for nonpayers (%s)', async (vatTreatment) => {
  get.mockResolvedValueOnce({
    clientName: 'Klient', currency: 'CZK', vatRate: 0, active: true,
    startDate: '2026-01-01', nextGenerationDate: '2026-02-01', dayOfMonth: 1, paymentTerms: 14,
    items: [{ id: 'item', description: 'Služba', quantity: 1, unitPrice: 500, unit: 'ks',
      vatTreatment, vatRate: 0, vatReason: vatTreatment === 'exempt' ? '§ 57' : '' }],
  }).mockResolvedValueOnce([]);
  render(
    <MemoryRouter initialEntries={['/recurring/1']}>
      <Routes><Route path="/recurring/:id" element={<RecurringInvoiceDetail />} /></Routes>
    </MemoryRouter>
  );
  expect(await screen.findByText('Služba')).toBeInTheDocument();
  if (vatTreatment === 'exempt') {
    expect(screen.getByText(/§ 57/)).toBeInTheDocument();
    expect(screen.getByLabelText('Rozpis DPH')).toBeInTheDocument();
  } else {
    expect(screen.queryByText(/DPH|Základ daně/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Rozpis DPH')).not.toBeInTheDocument();
  }
});
