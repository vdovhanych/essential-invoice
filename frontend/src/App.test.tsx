import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext';
import App from './App';

vi.mock('./context/AuthContext', () => ({
  useAuth: () => ({ user: {
    name: 'Jan Novák', vatPayer: true, onboardingCompleted: true, vatFilingStatus: 'payer',
    vatFilingEffectiveFrom: '2026-01-01', vatFilingFrequency: 'monthly',
  } }),
}));
vi.mock('./context/AIContext', () => ({ useAI: () => ({ aiStatus: { available: false } }) }));
vi.mock('./components/AIAssistant', () => ({ default: () => null }));
vi.mock('./utils/api', () => ({
  api: {
    get: async (url: string) => {
      if (url.includes('/period?period=')) return {
        deadline: '2026-02-25', issues: [], reconciliation: [], rows: {}, statement: [], documents: [], versions: [],
        forms: [{ type: 'DPHDP3', applicable: true, previousId: 'v1', previousSubmittedOn: '2026-02-01' },
          { type: 'DPHKH1', applicable: true }, { type: 'DPHSHV', applicable: false }],
        payment: { versionId: 'v1', submittedOn: '2026-02-01', payable: 395, paid: 0, remaining: 395, entries: [] },
        period: url.split('=')[1], from: '2026-01-01', to: '2026-01-31', outputVat: 500, deduction: 105,
        payable: 395, excess: 0, excludedDocuments: 0, drafts: 0, hasFilingBlockers: false,
      };
      if (url.endsWith('/workspace')) return {
        profile: { frequency: 'monthly', effectiveFrom: '2026-01-01', status: 'payer' }, documents: [], vatPayer: true,
      };
      if (url.endsWith('/code-lists')) return { offices: [], branches: [], countries: [] };
      return [];
    },
  },
}));

function LocationProbe() {
  const { pathname } = useLocation();
  return <output>{useNavigationType()} {pathname}</output>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem('theme-preference');
  document.documentElement.classList.remove('dark');
});

it.each([
  [390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark'],
] as const)('separates VAT from the accountant ZIP at %i px in %s mode', async (width, theme) => {
  vi.stubGlobal('innerWidth', width);
  localStorage.setItem('theme-preference', theme);
  render(<MemoryRouter initialEntries={['/exports']}>
    <ThemeProvider><App /><LocationProbe /></ThemeProvider>
  </MemoryRouter>);
  expect(await screen.findByRole('form', { name: 'Export pro účetní' })).toBeVisible();
  expect(screen.getByText('REPLACE /settings/exports')).toBeInTheDocument();
  expect(document.documentElement.classList.contains('dark')).toBe(theme === 'dark');
  const aside = screen.getByRole('complementary');
  expect(within(aside).getByRole('link', { name: 'Nastavení' })).toHaveAttribute('aria-current', 'page');
  expect(within(aside).queryByRole('link', { name: /Export/ })).not.toBeInTheDocument();
  const sidebarLink = within(aside).getByRole('link', { name: 'DPH' });
  let link = sidebarLink;
  if (width < 1024) {
    fireEvent.click(screen.getByRole('button', { name: 'Více' }));
    link = screen.getAllByRole('link', { name: 'DPH' }).find(item => item !== sidebarLink)!;
  }
  fireEvent.click(link);
  expect(await screen.findByText('PUSH /vat-filings')).toBeInTheDocument();
  expect(await screen.findByText('Odhad k úhradě')).toBeVisible();
  expect(sidebarLink).toHaveAttribute('aria-current', 'page');
  expect(screen.queryByRole('button', { name: 'Stáhnout ZIP' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Přehled' })).toHaveAttribute('aria-current', 'page');
  expect(screen.queryByRole('button', { name: 'Kontrola období' })).not.toBeInTheDocument();
  expect(screen.getByText('Co mám podat?')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '2026' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Květen 2026' }));
  const control = await screen.findByRole('article', { name: 'Kontrolní hlášení' });
  const payment = screen.getByRole('region', { name: /Zaplatit DPH/ });
  fireEvent.click(within(payment).getByRole('button', { name: 'Označit jako zaplacené' }));
  expect(within(payment).getByLabelText('Datum úhrady')).toBeVisible();
  expect(within(payment).getByRole('button', { name: 'Potvrdit úhradu' })).toBeVisible();
  fireEvent.click(within(control).getByRole('button', { name: 'Zkontrolovat' }));
  expect(within(control).getByRole('button', { name: 'Uložit novou verzi a stáhnout XML' })).toBeVisible();
  expect(await screen.findByRole('radio', { name: 'Květen 2026' })).toBeChecked();
  expect(sidebarLink).toHaveAttribute('aria-current', 'page');
});
