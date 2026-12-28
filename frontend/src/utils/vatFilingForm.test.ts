import { expect, it } from 'vitest';
import {
  blankFilingProfile,
  defaultFilingPeriod,
  filingPeriods,
  initialFilingPeriod,
  prefillFilingProfile,
} from './vatFilingForm';
it('uses existing profile details without overwriting reviewed filing values', () => {
  const result = prefillFilingProfile(
    { ...blankFilingProfile, firstName: 'Confirmed', status: 'identified' },
    {
      firstName: 'Suggested',
      lastName: 'Novák',
      status: 'payer',
      email: 'known@example.com',
    },
  );
  expect(result).toMatchObject({
    firstName: 'Confirmed',
    lastName: 'Novák',
    status: 'identified',
    email: 'known@example.com',
    effectiveFrom: '',
  });
});
it('selects the last completed month or quarter within the supported year', () => {
  expect(defaultFilingPeriod('monthly', new Date(2026, 8, 9))).toBe('2026-08');
  expect(defaultFilingPeriod('quarterly', new Date(2026, 8, 9))).toBe(
    '2026-Q2',
  );
  expect(defaultFilingPeriod('quarterly', new Date(2027, 0, 1))).toBe(
    '2026-Q4',
  );
});

it('includes both filing years and selects the first month of a new registration', () => {
  expect(filingPeriods()).toHaveLength(24);
  expect(filingPeriods('quarterly')).toHaveLength(8);
  expect(defaultFilingPeriod('monthly', new Date(2027, 1, 25))).toBe('2027-01');
  expect(defaultFilingPeriod('quarterly', new Date(2027, 3, 1))).toBe(
    '2027-Q1',
  );
  expect(defaultFilingPeriod('monthly', new Date(2029, 0, 1))).toBe('2027-12');
  const profile = {
    ...blankFilingProfile,
    status: 'payer' as const,
    effectiveFrom: '2027-01-15',
  };
  expect(initialFilingPeriod(profile, new Date(2027, 0, 15))).toBe('2027-01');
  expect(initialFilingPeriod(profile, new Date(2027, 2, 1))).toBe('2027-02');
});
