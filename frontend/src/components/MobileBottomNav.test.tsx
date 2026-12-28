import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import MobileBottomNav from './MobileBottomNav';

const mockLogout = vi.fn();
const mockOpenAssistant = vi.fn();
const mockSetTheme = vi.fn();
let mockAIAvailable = true;

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: '1', name: 'Test', email: 'test@test.com', vatFilingStatus: 'identified' },
    logout: mockLogout,
  })
}));

vi.mock('../context/AIContext', () => ({
  useAI: () => ({
    aiStatus: { available: mockAIAvailable },
    openAssistant: mockOpenAssistant,
  })
}));

vi.mock('../context/ThemeContext', () => ({
  useTheme: () => ({
    theme: 'system',
    resolvedTheme: 'light',
    setTheme: mockSetTheme,
  })
}));

vi.mock('lucide-react', () => ({
  LayoutDashboard: () => <span data-testid="dashboard-icon" />,
  FileText: () => <span data-testid="filetext-icon" />,
  Users: () => <span data-testid="users-icon" />,
  Plus: () => <span data-testid="plus-icon" />,
  MoreHorizontal: () => <span data-testid="more-icon" />,
  FileCheck2: () => <span data-testid="filecheck-icon" />,
  CreditCard: () => <span data-testid="creditcard-icon" />,
  Settings: () => <span data-testid="settings-icon" />,
  Receipt: () => <span data-testid="receipt-icon" />,
  Calculator: () => <span data-testid="calculator-icon" />,
  User: () => <span data-testid="user-icon" />,
  LogOut: () => <span data-testid="logout-icon" />,
  Sparkles: () => <span data-testid="sparkles-icon" />,
  Sun: () => <span data-testid="sun-icon" />,
  Moon: () => <span data-testid="moon-icon" />,
  Monitor: () => <span data-testid="monitor-icon" />,
}));

const renderNav = (props: { calculatorEnabled?: boolean } = {}, initialPath = '/') =>
  render(
    <MemoryRouter initialEntries={[initialPath]}>
      <MobileBottomNav calculatorEnabled={props.calculatorEnabled ?? false} />
    </MemoryRouter>
  );

describe('MobileBottomNav', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAIAvailable = true;
  });

  it('renders the four tabs and the create button', () => {
    renderNav();

    expect(screen.getByText('Přehled')).toBeInTheDocument();
    expect(screen.getByText('Faktury')).toBeInTheDocument();
    expect(screen.getByText('Kontakty')).toBeInTheDocument();
    expect(screen.getByText('Více')).toBeInTheDocument();
    expect(screen.getByLabelText('Nová faktura')).toBeInTheDocument();
  });

  it('links the create button to the new invoice page', () => {
    renderNav();

    expect(screen.getByLabelText('Nová faktura')).toHaveAttribute('href', '/invoices/new');
  });

  it('opens the More sheet with secondary navigation and no calculator by default', () => {
    renderNav();

    fireEvent.click(screen.getByText('Více'));

    expect(screen.getByText('Náklady')).toBeInTheDocument();
    expect(screen.getByText('Platby')).toBeInTheDocument();
    expect(screen.getByText('Nastavení')).toBeInTheDocument();
    expect(screen.getByText('Odhlásit se')).toBeInTheDocument();
    // The profile is reached through the settings index, not from here
    expect(screen.queryByText('Profil')).not.toBeInTheDocument();
    expect(screen.queryByText('Kalkulačka')).not.toBeInTheDocument();
  });

  it('keeps VAT in More and active for an identified person', () => {
    renderNav({}, '/vat-filings');
    fireEvent.click(screen.getByText('Více'));
    expect(screen.queryByText('Exporty')).not.toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'DPH' });
    expect(link).toHaveAttribute('href', '/vat-filings');
    expect(link).toHaveAttribute('aria-current', 'page');
    fireEvent.click(link);
    expect(screen.queryByText('DPH')).not.toBeInTheDocument();
  });

  it('shows the calculator link in the More sheet when enabled', () => {
    renderNav({ calculatorEnabled: true });

    fireEvent.click(screen.getByText('Více'));

    expect(screen.getByText('Kalkulačka')).toBeInTheDocument();
  });

  it('closes the More sheet when a link is clicked', () => {
    renderNav();

    fireEvent.click(screen.getByText('Více'));
    fireEvent.click(screen.getByText('Náklady'));

    expect(screen.queryByText('Nastavení')).not.toBeInTheDocument();
  });

  it('opens the AI assistant from the More sheet and closes the sheet', () => {
    renderNav();

    fireEvent.click(screen.getByText('Více'));
    fireEvent.click(screen.getByText('AI Asistent'));

    expect(mockOpenAssistant).toHaveBeenCalled();
    expect(screen.queryByText('Nastavení')).not.toBeInTheDocument();
  });

  it('hides the AI assistant entry when AI is not available', () => {
    mockAIAvailable = false;
    renderNav();

    fireEvent.click(screen.getByText('Více'));

    expect(screen.queryByText('AI Asistent')).not.toBeInTheDocument();
  });

  it('shows the appearance toggle in the More sheet and switches theme', () => {
    renderNav();

    fireEvent.click(screen.getByText('Více'));

    // A single action row now, matching the other rows: it switches and closes
    fireEvent.click(screen.getByText('Tmavý režim'));
    expect(mockSetTheme).toHaveBeenCalledWith('dark');
    expect(screen.queryByText('Odhlásit se')).not.toBeInTheDocument();
  });

  it('calls logout from the More sheet', () => {
    renderNav();

    fireEvent.click(screen.getByText('Více'));
    fireEvent.click(screen.getByText('Odhlásit se'));

    expect(mockLogout).toHaveBeenCalled();
  });

  describe('More sheet drag-to-dismiss', () => {
    // The sheet is the grabber's parent's parent: grabber span -> button -> sheet
    const openSheet = () => {
      fireEvent.click(screen.getByText('Více'));
      const grabber = screen.getByLabelText('Zavřít');
      return grabber.parentElement as HTMLElement;
    };

    const drag = (sheet: HTMLElement, from: number, to: number) => {
      fireEvent.touchStart(sheet, { touches: [{ clientY: from }] });
      fireEvent.touchMove(sheet, { touches: [{ clientY: to }] });
      fireEvent.touchEnd(sheet);
    };

    it('closes the sheet when the grabber is tapped', () => {
      renderNav();
      openSheet();

      fireEvent.click(screen.getByLabelText('Zavřít'));

      expect(screen.queryByText('Odhlásit se')).not.toBeInTheDocument();
    });

    it('follows the finger while dragging down', () => {
      renderNav();
      const sheet = openSheet();

      fireEvent.touchStart(sheet, { touches: [{ clientY: 100 }] });
      fireEvent.touchMove(sheet, { touches: [{ clientY: 160 }] });

      expect(sheet.style.transform).toBe('translateY(60px)');
      // No transition while the finger is down, or the sheet lags behind it
      expect(sheet.style.transition).toBe('none');
    });

    it('does not follow upward drags past its resting position', () => {
      renderNav();
      const sheet = openSheet();

      fireEvent.touchStart(sheet, { touches: [{ clientY: 100 }] });
      fireEvent.touchMove(sheet, { touches: [{ clientY: 40 }] });

      expect(sheet.style.transform).toBe('translateY(0px)');
    });

    it('closes on a long pull down', () => {
      renderNav();
      const sheet = openSheet();

      drag(sheet, 100, 250); // 150px, past the 88px threshold

      expect(screen.queryByText('Odhlásit se')).not.toBeInTheDocument();
    });

    it('springs back when the pull is too short', () => {
      renderNav();
      const sheet = openSheet();

      drag(sheet, 100, 120); // 20px, under both thresholds

      expect(screen.getByText('Odhlásit se')).toBeInTheDocument();
      expect(sheet.style.transform).toBe('translateY(0px)');
    });

    it('closes on a short but fast flick', () => {
      renderNav();
      const sheet = openSheet();

      // 50px covered instantly: under the distance threshold, over the velocity one
      const now = vi.spyOn(Date, 'now');
      now.mockReturnValue(1000);
      fireEvent.touchStart(sheet, { touches: [{ clientY: 100 }] });
      fireEvent.touchMove(sheet, { touches: [{ clientY: 150 }] });
      now.mockReturnValue(1020); // 50px / 20ms = 2.5 px/ms
      fireEvent.touchEnd(sheet);
      now.mockRestore();

      expect(screen.queryByText('Odhlásit se')).not.toBeInTheDocument();
    });

    it('reopens at rest after being dragged closed', () => {
      renderNav();
      const sheet = openSheet();
      drag(sheet, 100, 250);

      const reopened = openSheet();

      expect(reopened.style.transform).toBe('translateY(0px)');
    });

    it('leaves a tap on a sheet link working', () => {
      renderNav();
      const sheet = openSheet();

      // A tap is a touch sequence with no movement — it must not be read as a drag
      fireEvent.touchStart(sheet, { touches: [{ clientY: 100 }] });
      fireEvent.touchEnd(sheet);

      expect(screen.getByText('Náklady')).toBeInTheDocument();
      fireEvent.click(screen.getByText('Náklady'));
      expect(screen.queryByText('Odhlásit se')).not.toBeInTheDocument();
    });
  });

  it('highlights the active tab based on the current path', () => {
    renderNav({}, '/invoices');

    const invoicesLink = screen.getByText('Faktury').closest('a');
    expect(invoicesLink?.className).toContain('text-accent');

    const dashboardLink = screen.getByText('Přehled').closest('a');
    expect(dashboardLink?.className).not.toContain('text-accent');
  });
});
