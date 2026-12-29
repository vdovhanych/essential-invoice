import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { toast } from 'sonner';
import Profile from './Profile';
import { api } from '../utils/api';

const mockUpdateProfile = vi.fn();
const mockRefreshUser = vi.fn();
const mockLogout = vi.fn();
let taxSettings: Record<string, unknown> = {};

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: '1', name: 'Test', email: 'test@test.com', ...taxSettings },
    token: 'test-token',
    updateProfile: mockUpdateProfile,
    refreshUser: mockRefreshUser,
    logout: mockLogout,
  })
}));

vi.mock('../utils/api', () => ({
  api: {
    post: vi.fn(),
    delete: vi.fn(),
    uploadFile: vi.fn(),
  }
}));

// Every lucide icon stubs out, so adding an icon never breaks these tests.
// No JSX in here — the factory is hoisted above the JSX runtime import.
vi.mock('lucide-react', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(Object.keys(actual).map((name) => [name, () => null]));
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/profile" element={<Profile />} />
        <Route path="/profile/:section" element={<Profile />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('Profile Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    taxSettings = {};
  });

  it.each(['payer', 'identified'])('manages %s registration in one place but allows company DIČ edits', status => {
    taxSettings = { vatFilingStatus: status };
    renderAt('/profile/company');
    expect(screen.getByLabelText('Jsem plátce DPH')).toBeDisabled();
    expect(document.querySelector('input[name="companyDic"]')).toBeEnabled();
  });

  it('keeps identified-person setup reachable for a nonpayer', () => {
    renderAt('/profile/company');
    expect(screen.getByRole('link', { name: 'Nastavení DPH a identifikované osoby' }))
      .toHaveAttribute('href', '/vat-filings?section=profile');
  });

  it('renders paušální daň section with "Používám paušální daň" checkbox', () => {
    renderAt('/profile/bank');

    expect(screen.getByText('Paušální daň')).toBeInTheDocument();
    expect(screen.getByLabelText('Používám paušální daň')).toBeInTheDocument();
  });

  describe('VAT and flat-rate tax', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-07-01T10:00:00Z'));
    });
    afterEach(() => { vi.useRealTimers(); });

    it('warns before saving undated VAT and keeps the selected tier and limit', async () => {
      taxSettings = { pausalniDanEnabled: true, pausalniDanTier: 2, pausalniDanLimit: 2000000 };
      renderAt('/profile/company');
      const vat = screen.getByLabelText('Jsem plátce DPH');
      fireEvent.click(vat);
      expect(screen.getByRole('status')).toHaveTextContent(/uložením vypnete sledování/i);
      expect(screen.getByRole('link', { name: /Nastavení DPH/ })).toHaveAttribute('href', '/vat-filings?section=profile');
      fireEvent.click(vat);
      expect(screen.queryByRole('button', { name: /uložit změny/i })).not.toBeInTheDocument();
      fireEvent.click(vat);
      fireEvent.click(screen.getByRole('button', { name: /uložit změny/i }));
      await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
      expect(mockUpdateProfile).toHaveBeenCalledWith(expect.objectContaining({
        vatPayer: true, pausalniDanEnabled: false, pausalniDanTier: 2, pausalniDanLimit: 2000000,
      }));
    });

    it.each([
      { vatPayer: true },
      { vatFilingStatus: 'payer', vatFilingEffectiveFrom: '2025-12-31', pausalniDanEnabled: true },
      { vatFilingStatus: 'payer', vatFilingEffectiveFrom: '2026-01-01', pausalniDanEnabled: true },
      { vatFilingStatus: 'payer', vatFilingEffectiveFrom: '2026-07-01', pausalniDanEnabled: false },
    ])('prevents new or ineligible tracking for an active payer %o', settings => {
      taxSettings = settings;
      renderAt('/profile/bank');
      const tracking = screen.getByLabelText('Používám paušální daň');
      expect(tracking).toBeDisabled();
      expect(tracking).not.toBeChecked();
      expect(tracking).toHaveAccessibleDescription(/Plátce DPH nemůže/);
      expect(screen.queryByText('Pásmo paušální daně')).not.toBeInTheDocument();
    });

    it.each([
      { vatFilingStatus: 'identified', vatFilingEffectiveFrom: '2026-01-01' },
      { vatFilingStatus: 'payer', vatFilingEffectiveFrom: '2026-07-02' },
    ])('allows flat-rate tax before VAT starts or for an identified person %o', settings => {
      taxSettings = settings;
      renderAt('/profile/bank');
      fireEvent.click(screen.getByLabelText('Používám paušální daň'));
      expect(screen.getByText('Pásmo paušální daně')).toBeInTheDocument();
    });

    it('explains a conflicting VAT registration when saving a stale profile', async () => {
      mockUpdateProfile.mockRejectedValueOnce(new Error('flat_tax_unavailable_for_vat_payer'));
      renderAt('/profile/bank');
      fireEvent.click(screen.getByLabelText('Používám paušální daň'));
      fireEvent.click(screen.getByRole('button', { name: /uložit změny/i }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/obnovte stránku/i)));
      expect(screen.getByRole('button', { name: /uložit změny/i })).toBeEnabled();
    });

    it('lets a mid-year payer keep tracking through December or turn it off permanently', async () => {
      taxSettings = { vatFilingStatus: 'payer', vatFilingEffectiveFrom: '2026-07-01', pausalniDanEnabled: true };
      renderAt('/profile/bank');
      const tracking = screen.getByLabelText('Používám paušální daň');
      expect(tracking).toBeChecked();
      expect(tracking).toHaveAccessibleDescription(/do 31. prosince/);
      fireEvent.click(tracking);
      expect(tracking).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: /uložit změny/i }));
      await waitFor(() => expect(tracking).toBeDisabled());
      expect(mockUpdateProfile).toHaveBeenCalledWith(expect.objectContaining({ pausalniDanEnabled: false }));
    });
  });

  it('vatPayer defaults to false for user with undefined vatPayer', () => {
    renderAt('/profile/company');

    const vatPayerCheckbox = screen.getByLabelText('Jsem plátce DPH') as HTMLInputElement;
    expect(vatPayerCheckbox.checked).toBe(false);

    // DIČ field should be disabled since vatPayer is false
    const dicInput = document.querySelector('input[name="companyDic"]') as HTMLInputElement;
    expect(dicInput.disabled).toBe(true);
  });

  it('reveals the save bar only once a field changes, and discard restores the saved value', () => {
    renderAt('/profile/company');

    expect(screen.queryByRole('button', { name: /uložit změny/i })).not.toBeInTheDocument();

    const companyName = document.querySelector('input[name="companyName"]') as HTMLInputElement;
    fireEvent.change(companyName, { target: { value: 'Nová firma' } });

    expect(screen.getByRole('button', { name: /uložit změny/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /zahodit/i }));

    expect((document.querySelector('input[name="companyName"]') as HTMLInputElement).value).toBe('');
    expect(screen.queryByRole('button', { name: /uložit změny/i })).not.toBeInTheDocument();
    expect(mockUpdateProfile).not.toHaveBeenCalled();
  });

  it('signs out the current browser after a successful password change', async () => {
    vi.mocked(api.post).mockResolvedValue({ message: 'ok' });
    renderAt('/profile/password');
    for (const [name, value] of Object.entries({ currentPassword: 'old-password', newPassword: 'new-password', confirmPassword: 'new-password' })) {
      fireEvent.change(document.querySelector(`input[name="${name}"]`)!, { target: { value } });
    }
    fireEvent.click(screen.getByRole('button', { name: /^Změnit heslo$/ }));
    await waitFor(() => expect(mockLogout).toHaveBeenCalledOnce());
  });

  it('shows the password save bar only once a password field is typed into', () => {
    renderAt('/profile/password');

    expect(screen.queryByRole('button', { name: /^Změnit heslo$/ })).not.toBeInTheDocument();

    const current = document.querySelector('input[name="currentPassword"]') as HTMLInputElement;
    fireEvent.change(current, { target: { value: 'secret123' } });

    expect(screen.getByRole('button', { name: /^Změnit heslo$/ })).toBeInTheDocument();
  });

  it('paušální daň fields appear when checkbox is checked', () => {
    renderAt('/profile/bank');

    // Initially no tier/limit selects
    expect(document.querySelector('select[name="pausalniDanTier"]')).toBeNull();
    expect(document.querySelector('select[name="pausalniDanLimit"]')).toBeNull();

    // Check the paušální daň checkbox
    const pausalniCheckbox = screen.getByLabelText('Používám paušální daň');
    fireEvent.click(pausalniCheckbox);

    // Tier and limit selects should now appear
    expect(document.querySelector('select[name="pausalniDanTier"]')).toBeTruthy();
    expect(document.querySelector('select[name="pausalniDanLimit"]')).toBeTruthy();
    expect(screen.getByText('Pásmo paušální daně')).toBeInTheDocument();
    expect(screen.getByText('Limit příjmů')).toBeInTheDocument();
  });

  describe('mobile index', () => {
    it('summarises the profile and drills into each section', () => {
      renderAt('/profile');
      // The desktop nav renders alongside (hidden by CSS), so scope to the index
      const index = within(screen.getByTestId('profile-index'));

      expect(index.getByRole('link', { name: /Jméno/ })).toHaveAttribute('href', '/profile/personal');
      expect(index.getByRole('link', { name: /Bankovní účet/ })).toHaveAttribute('href', '/profile/bank');
      // Language is not repeated here — it lives in Settings
      expect(index.queryByText('Jazyk')).not.toBeInTheDocument();

      // The email row is read-only, so it never becomes a link
      expect(index.queryByRole('link', { name: /test@test.com/ })).not.toBeInTheDocument();
    });

    it('opens the delete-account modal straight from the security row', () => {
      renderAt('/profile');

      const index = within(screen.getByTestId('profile-index'));
      fireEvent.click(index.getByRole('button', { name: /Smazat účet/ }));

      expect(screen.getByRole('heading', { name: 'Opravdu chcete smazat účet?' })).toBeInTheDocument();
    });
  });
});
