import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Layout from './Layout';

const mockLogout = vi.fn();
let registration: Record<string, unknown> = {};

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: '1', name: 'Jan Dvořák', email: 'jan@test.cz', ...registration },
    logout: mockLogout,
  }),
}));

vi.mock('../context/ThemeContext', () => ({
  useTheme: () => ({ theme: 'system', setTheme: vi.fn() }),
}));

vi.mock('../context/AIContext', () => ({
  useAI: () => ({ aiStatus: { available: false }, openAssistant: vi.fn() }),
}));

const mockGet = vi.fn();
vi.mock('../utils/api', () => ({
  api: { get: (...args: unknown[]) => mockGet(...args) },
}));

// Child components pull their own data; out of scope here
vi.mock('./AIAssistant', () => ({ default: () => null }));
vi.mock('./CommandPalette', () => ({ default: () => null }));
vi.mock('./MobileBottomNav', () => ({ default: () => null }));

vi.mock('lucide-react', () => {
  const icon = (name: string) => () => <span data-testid={`${name}-icon`} />;
  return {
    LayoutDashboard: icon('dashboard'),
    FileText: icon('filetext'),
    Users: icon('users'),
    FileCheck2: icon('filecheck'),
    CreditCard: icon('creditcard'),
    Settings: icon('settings'),
    LogOut: icon('logout'),
    User: icon('user'),
    ChevronDown: icon('chevron'),
    Calculator: icon('calculator'),
    Receipt: icon('receipt'),
    Sun: icon('sun'),
    Moon: icon('moon'),
    Monitor: icon('monitor'),
    Search: icon('search'),
    CloudOff: icon('cloudoff'),
  };
});

function renderLayout(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Layout />
    </MemoryRouter>
  );
}

describe('Layout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registration = { vatPayer: true };
    mockGet.mockReset();
    mockGet.mockImplementation((url: string) => {
      if (url === '/settings') return Promise.resolve({ calculatorEnabled: false });
      if (url === '/dashboard') return Promise.resolve({ unmatchedPayments: 3 });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
  });

  it.each(['/vat-filings', '/vat-filings?section=review'])('keeps VAT active at %s', async (path) => {
    renderLayout(path);
    const link = await screen.findByRole('link', { name: 'DPH' });
    expect(link).toHaveAttribute('href', '/vat-filings');
    expect(link).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Nastavení').closest('a')).not.toHaveAttribute('aria-current');
  });

  it.each([
    [true, null, true], [false, 'identified', true], [false, 'payer', true],
    [false, 'nonpayer', false], [false, null, false], [undefined, null, false],
  ] as const)('shows VAT for payer=%s and registration=%s only when applicable', async (vatPayer, vatFilingStatus, expected) => {
    registration = { vatPayer, vatFilingStatus };
    renderLayout('/settings/exports');
    expect(await screen.findByRole('link', { name: 'Nastavení' })).toHaveAttribute('aria-current', 'page');
    expect(!!screen.queryByRole('link', { name: 'DPH' })).toBe(expected);
    expect(screen.queryByRole('link', { name: /Export/ })).not.toBeInTheDocument();
  });

  it('renders the user in the sidebar footer with initials', async () => {
    renderLayout();
    expect(await screen.findByText('Jan Dvořák')).toBeInTheDocument();
    expect(screen.getByText('JD')).toBeInTheDocument();
  });

  it('opens the user menu upward from the sidebar footer', async () => {
    renderLayout();
    fireEvent.click(await screen.findByText('Jan Dvořák'));

    const profileLink = screen.getByText('Profil').closest('a');
    expect(profileLink).toHaveAttribute('href', '/profile');
    // The panel is anchored above the trigger
    expect(profileLink?.parentElement?.className).toContain('bottom-full');

    fireEvent.click(screen.getByText('Odhlásit se'));
    expect(mockLogout).toHaveBeenCalled();
  });

  it('shows the unmatched count as a badge on Payments', async () => {
    renderLayout();
    await waitFor(() => expect(screen.getByText('3')).toBeInTheDocument());
    expect(screen.getByText('3').closest('a')).toHaveAttribute('href', '/payments');
  });

  it('hides the badge when nothing needs review', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/settings') return Promise.resolve({ calculatorEnabled: false });
      if (url === '/dashboard') return Promise.resolve({ unmatchedPayments: 0 });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    renderLayout();
    await screen.findByText('Jan Dvořák');
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });
});
