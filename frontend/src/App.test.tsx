import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext';
import App from './App';

vi.mock('./context/AuthContext', () => ({
  useAuth: () => ({ user: { name: 'Jan Novák', vatPayer: true, onboardingCompleted: true } }),
}));
vi.mock('./context/AIContext', () => ({ useAI: () => ({ aiStatus: { available: false } }) }));
vi.mock('./components/AIAssistant', () => ({ default: () => null }));
vi.mock('./utils/api', () => ({
  api: {
    get: async (url: string) => {
      if (url.endsWith('/workspace')) return { profile: null, documents: [], vatPayer: true };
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
] as const)('redirects old export links and keeps the filing workspace under Exports at %i px in %s mode', async (width, theme) => {
  vi.stubGlobal('innerWidth', width);
  localStorage.setItem('theme-preference', theme);
  render(<MemoryRouter initialEntries={['/settings/exports']}>
    <ThemeProvider><App /><LocationProbe /></ThemeProvider>
  </MemoryRouter>);
  expect(await screen.findByRole('heading', { name: 'Exporty', level: 1 })).toBeVisible();
  expect(screen.getByText('REPLACE /exports')).toBeInTheDocument();
  expect(document.documentElement.classList.contains('dark')).toBe(theme === 'dark');
  fireEvent.click(screen.getByRole('link', { name: 'Otevřít podání DPH' }));
  expect(await screen.findByText('PUSH /vat-filings')).toBeInTheDocument();
  const aside = screen.getByRole('complementary');
  const sidebarLink = within(aside).getByRole('link', { name: 'Exporty' });
  let link = sidebarLink;
  if (width < 1024) {
    fireEvent.click(screen.getByRole('button', { name: 'Více' }));
    link = screen.getAllByRole('link', { name: 'Exporty' }).find(item => item !== sidebarLink)!;
  }
  expect(link).toHaveAttribute('aria-current', 'page');
  fireEvent.click(link);
  expect(await screen.findByText('PUSH /exports')).toBeInTheDocument();
  expect(screen.getAllByRole('link', { name: 'Exporty' })).toHaveLength(1);
});
