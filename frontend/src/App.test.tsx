import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext';
import App from './App';

const payer = {
  vatPayer: true, vatFilingStatus: 'payer',
  vatFilingEffectiveFrom: '2026-01-01', vatFilingFrequency: 'monthly',
};
let registration: Record<string, unknown> = payer;
vi.mock('./context/AuthContext', () => ({
  useAuth: () => ({ user: { name: 'Jan Novák', onboardingCompleted: true, ...registration } }),
}));
let assistantOpen = false;
vi.mock('./context/AIContext', () => ({
  useAI: () => ({ aiStatus: { available: assistantOpen }, assistantOpen, checkAIStatus: vi.fn() }),
}));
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
      if (url.endsWith('/workspace')) return registration.vatPayer ? {
        profile: { frequency: 'monthly', effectiveFrom: '2026-01-01', status: 'payer' }, documents: [], vatPayer: true,
      } : { profile: null, documents: [], vatPayer: false };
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
  registration = payer;
  assistantOpen = false;
  vi.unstubAllGlobals();
  localStorage.removeItem('theme-preference');
  document.documentElement.classList.remove('dark');
});

it.each([false, true])('shows the VAT assistant prompt according to the profile (payer %s)', async vatPayer => {
  registration = { vatPayer };
  assistantOpen = true;
  render(<MemoryRouter initialEntries={['/settings/exports']}>
    <ThemeProvider><App /></ThemeProvider>
  </MemoryRouter>);
  expect(await screen.findByRole('button', { name: /Vyplatí se mi paušální daň/ })).toBeVisible();
  expect(!!screen.queryByRole('button', { name: /přiznání k DPH/ })).toBe(vatPayer);
  await screen.findByRole('form', { name: 'Export pro účetní' });
});

const layouts = [
  [390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark'],
] as const;

it.each(layouts)('keeps registration reachable without showing VAT tools to nonpayers at %i px in %s mode', async (width, theme) => {
  registration = { vatPayer: false };
  vi.stubGlobal('innerWidth', width);
  localStorage.setItem('theme-preference', theme);
  render(<MemoryRouter initialEntries={['/settings/exports']}>
    <ThemeProvider><App /></ThemeProvider>
  </MemoryRouter>);
  expect(await screen.findByRole('button', { name: 'Stáhnout ZIP' })).toBeVisible();
  expect(document.documentElement.classList.contains('dark')).toBe(theme === 'dark');
  if (width < 1024) fireEvent.click(screen.getByRole('button', { name: 'Více' }));
  expect(screen.queryAllByText(/DPH|zdanitelného plnění/)).toHaveLength(0);
  if (width < 1024) {
    const settings = screen.getAllByRole('link', { name: 'Nastavení' });
    fireEvent.click(settings.find(link => !link.closest('aside'))!);
    const index = await screen.findByTestId('settings-index');
    fireEvent.click(within(index).getByRole('link', { name: 'Firemní údaje' }));
  } else {
    fireEvent.click(screen.getByRole('button', { name: /Jan Novák/ }));
    fireEvent.click(screen.getByRole('link', { name: 'Profil' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Firemní údaje' }));
  }
  fireEvent.click(await screen.findByRole('link', { name: 'Nastavení DPH a identifikované osoby' }));
  expect(await screen.findByLabelText('Registrace k DPH')).toHaveValue('nonpayer');
  expect(screen.queryByRole('button', { name: 'Uložit' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Doklady' })).not.toBeInTheDocument();
});

it.each(layouts)('explains disabled flat tax tracking to a VAT payer at %i px in %s mode', async (width, theme) => {
  vi.stubGlobal('innerWidth', width);
  localStorage.setItem('theme-preference', theme);
  render(<MemoryRouter initialEntries={['/profile/bank']}>
    <ThemeProvider><App /></ThemeProvider>
  </MemoryRouter>);
  const toggle = await screen.findByLabelText('Používám paušální daň');
  expect(document.documentElement.classList.contains('dark')).toBe(theme === 'dark');
  expect(toggle).toBeVisible();
  expect(toggle).toBeDisabled();
  expect(toggle).not.toBeChecked();
  expect(toggle).toHaveAccessibleDescription(/Plátce DPH nemůže/);
});

it.each(layouts)('separates VAT from the accountant ZIP at %i px in %s mode', async (width, theme) => {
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
