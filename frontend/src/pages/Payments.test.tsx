import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import i18n from '../i18n/i18n';
import Payments from './Payments';

// Mock sonner
const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();
vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

// Mock the API
const mockGet = vi.fn();
const mockPost = vi.fn();
const mockDelete = vi.fn();

vi.mock('../utils/api', () => ({
  api: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
    put: vi.fn()
  }
}));

// Mock lucide-react icons
vi.mock('lucide-react', () => ({
  CreditCard: () => <span data-testid="creditcard-icon" />,
  Search: () => <span data-testid="search-icon" />,
  Link2: () => <span data-testid="link2-icon" />,
  Unlink: () => <span data-testid="unlink-icon" />,
  X: () => <span data-testid="x-icon" />,
  RefreshCw: () => <span data-testid="refresh-icon" />,
  Trash2: () => <span data-testid="trash-icon" />
}));

const mockPayments = [
  {
    id: 'payment-1',
    invoiceId: null,
    invoiceNumber: null,
    amount: 10000,
    currency: 'CZK',
    variableSymbol: '202601001',
    senderName: 'Test Client',
    senderAccount: '123456/0100',
    message: 'Payment for invoice',
    transactionCode: 'TRX123',
    transactionDate: '2026-01-15',
    matchedAt: null,
    matchMethod: null
  },
  {
    id: 'payment-2',
    invoiceId: 'invoice-1',
    invoiceNumber: '202601001',
    amount: 20000,
    currency: 'CZK',
    variableSymbol: '202601002',
    senderName: 'Another Client',
    senderAccount: '654321/0100',
    message: null,
    transactionCode: 'TRX456',
    transactionDate: '2026-01-20',
    matchedAt: '2026-01-20T10:00:00Z',
    matchMethod: 'automatic'
  }
];

const renderWithRouter = (component: React.ReactElement) => {
  return render(<BrowserRouter>{component}</BrowserRouter>);
};

describe('Payments Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Fully reset once-queues too — the page now fetches once, so leftover
    // mockResolvedValueOnce values would leak across tests
    mockGet.mockReset();
    mockPost.mockReset();
    mockDelete.mockReset();
    // Mock window.confirm
    vi.stubGlobal('confirm', vi.fn(() => true));
  });

  it('should render payments list', async () => {
    mockGet.mockResolvedValueOnce(mockPayments);

    renderWithRouter(<Payments />);

    await waitFor(() => {
      expect(screen.getAllByText('Test Client').length).toBeGreaterThan(0);
      expect(screen.getAllByText('Another Client').length).toBeGreaterThan(0);
    });
  });

  it('should show delete button for unmatched payments', async () => {
    mockGet.mockResolvedValueOnce(mockPayments);

    renderWithRouter(<Payments />);

    await waitFor(() => {
      const deleteButtons = screen.getAllByTitle('Smazat platbu');
      // Only unmatched payment should have delete button
      expect(deleteButtons).toHaveLength(1);
    });
  });

  it('should not show delete button for matched payments', async () => {
    mockGet.mockResolvedValueOnce([mockPayments[1]]); // Only matched payment

    renderWithRouter(<Payments />);

    await waitFor(() => {
      expect(screen.queryByTitle('Smazat platbu')).not.toBeInTheDocument();
      expect(screen.getByTitle('Zrušit spárování')).toBeInTheDocument();
    });
  });

  it('should delete unmatched payment successfully', async () => {
    mockGet
      .mockResolvedValueOnce(mockPayments)
      .mockResolvedValueOnce([mockPayments[1]]); // After delete, only matched payment remains
    mockDelete.mockResolvedValueOnce({ message: 'Payment deleted successfully' });

    renderWithRouter(<Payments />);

    await waitFor(() => {
      expect(screen.getAllByText('Test Client').length).toBeGreaterThan(0);
    });

    // Click delete button
    const deleteButton = screen.getByTitle('Smazat platbu');
    fireEvent.click(deleteButton);

    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith('/payments/payment-1');
      expect(mockToastSuccess).toHaveBeenCalledWith('Platba byla smazána');
    });

    // Verify payments list is reloaded
    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  });

  it('should show confirmation dialog before deleting', async () => {
    const mockConfirm = vi.fn(() => false); // User cancels
    vi.stubGlobal('confirm', mockConfirm);

    mockGet.mockResolvedValueOnce(mockPayments);

    renderWithRouter(<Payments />);

    await waitFor(() => {
      expect(screen.getAllByText('Test Client').length).toBeGreaterThan(0);
    });

    const deleteButton = screen.getByTitle('Smazat platbu');
    fireEvent.click(deleteButton);

    expect(mockConfirm).toHaveBeenCalledWith(
      'Opravdu chcete smazat tuto platbu? Tuto akci nelze vrátit zpět.'
    );
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('should handle delete error', async () => {
    mockGet.mockResolvedValueOnce(mockPayments);
    mockDelete.mockRejectedValueOnce(new Error('Failed to delete payment'));

    renderWithRouter(<Payments />);

    await waitFor(() => {
      expect(screen.getAllByText('Test Client').length).toBeGreaterThan(0);
    });

    const deleteButton = screen.getByTitle('Smazat platbu');
    fireEvent.click(deleteButton);

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith('Failed to delete payment');
    });
  });

  it('should unmatch a matched payment', async () => {
    mockGet
      .mockResolvedValueOnce([mockPayments[1]])
      .mockResolvedValueOnce([{ ...mockPayments[1], invoiceId: null, matchedAt: null }]);
    mockPost.mockResolvedValueOnce({ message: 'Payment unmatched successfully' });

    renderWithRouter(<Payments />);

    await waitFor(() => {
      expect(screen.getAllByText('Another Client').length).toBeGreaterThan(0);
    });

    const unmatchButton = screen.getByTitle('Zrušit spárování');
    fireEvent.click(unmatchButton);

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/payments/payment-2/unmatch');
      expect(mockToastSuccess).toHaveBeenCalledWith('Spárování bylo zrušeno');
    });
  });

  it('should filter unmatched payments', async () => {
    mockGet
      .mockResolvedValueOnce(mockPayments)
      .mockResolvedValueOnce([mockPayments[0]]); // Only unmatched

    renderWithRouter(<Payments />);

    await waitFor(() => {
      expect(screen.getAllByText('Test Client').length).toBeGreaterThan(0);
    });

    const unmatchedFilterButton = screen.getAllByRole('button', { name: /Nespárované/ })[0];
    fireEvent.click(unmatchedFilterButton);

    // Client-side filter: no refetch, matched payment hidden
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(screen.queryAllByText('Another Client')).toHaveLength(0);
    expect(screen.getAllByText('Test Client').length).toBeGreaterThan(0);
  });

  it('should filter matched payments', async () => {
    mockGet
      .mockResolvedValueOnce(mockPayments)
      .mockResolvedValueOnce([mockPayments[1]]); // Only matched

    renderWithRouter(<Payments />);

    await waitFor(() => {
      expect(screen.getAllByText('Test Client').length).toBeGreaterThan(0);
    });

    const matchedFilterButton = screen.getAllByRole('button', { name: /^Spárované/ })[0];
    fireEvent.click(matchedFilterButton);

    // Client-side filter: no refetch, unmatched payment hidden
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(screen.queryAllByText('Test Client')).toHaveLength(0);
    expect(screen.getAllByText('Another Client').length).toBeGreaterThan(0);
  });

  it('should search payments by sender name', async () => {
    mockGet.mockResolvedValueOnce(mockPayments);

    renderWithRouter(<Payments />);

    await waitFor(() => {
      expect(screen.getAllByText('Test Client').length).toBeGreaterThan(0);
      expect(screen.getAllByText('Another Client').length).toBeGreaterThan(0);
    });

    const searchInput = screen.getAllByPlaceholderText('Hledat platby...')[0];
    fireEvent.change(searchInput, { target: { value: 'Test Client' } });

    // Only first payment should be visible (sender name is "Test Client")
    expect(screen.getAllByText('Test Client').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('Another Client')).toHaveLength(0);
  });

  it('updates both mobile and desktop empty states when the language changes', async () => {
    mockGet.mockResolvedValueOnce([]);
    renderWithRouter(<Payments />);
    expect(await screen.findAllByText('Žádné platby nenalezeny')).toHaveLength(2);

    const originalLanguage = i18n.language;
    try {
      await act(async () => { await i18n.changeLanguage('en'); });
      expect(screen.getAllByText('No payments found')).toHaveLength(2);
      expect(screen.queryAllByText('Žádné platby nenalezeny')).toHaveLength(0);
    } finally {
      await act(async () => { await i18n.changeLanguage(originalLanguage); });
    }
  });

  it('distinguishes a filtered miss from having no payments', async () => {
    mockGet.mockResolvedValueOnce(mockPayments);

    renderWithRouter(<Payments />);

    await waitFor(() => {
      expect(screen.getAllByText('Test Client').length).toBeGreaterThan(0);
    });

    const searchInput = screen.getAllByPlaceholderText('Hledat platby...')[0];
    fireEvent.change(searchInput, { target: { value: 'neexistuje' } });

    expect(screen.getAllByText('Žádné platby neodpovídají filtrům').length).toBeGreaterThan(0);
    // Not the first-run copy
    expect(screen.queryByText('Platby se automaticky načítají z vašeho emailu')).not.toBeInTheDocument();

    fireEvent.click(screen.getAllByText('Zrušit filtry')[0]);
    expect(screen.getAllByText('Test Client').length).toBeGreaterThan(0);
  });

  it('should check for new payments via email', async () => {
    mockGet.mockResolvedValueOnce(mockPayments).mockResolvedValueOnce(mockPayments);
    mockPost.mockResolvedValueOnce({ message: 'Email check completed', processed: 2 });

    renderWithRouter(<Payments />);

    await waitFor(() => {
      expect(screen.getAllByText('Test Client').length).toBeGreaterThan(0);
    });

    const checkEmailButton = screen.getByRole('button', { name: /zkontrolovat emaily/i });
    fireEvent.click(checkEmailButton);

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/payments/check-emails');
      expect(mockToastSuccess).toHaveBeenCalledWith(
        'Kontrola emailů dokončena. Pokud byly nalezeny nové platby, zobrazí se v seznamu.'
      );
    });
  });
});
