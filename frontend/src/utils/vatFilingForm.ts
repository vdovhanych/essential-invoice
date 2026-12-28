import type { FilingProfile } from '../types/vatFiling';

export const blankFilingProfile: FilingProfile = {
  status: 'nonpayer',
  personType: 'individual',
  frequency: 'monthly',
  vatId: '',
  firstName: '',
  lastName: '',
  street: '',
  houseNumber: '',
  houseOrientation: '',
  city: '',
  postcode: '',
  taxOffice: '',
  taxOfficeBranch: '',
  activityCode: '',
  email: '',
  effectiveFrom: '',
};
export function prefillFilingProfile(
  saved: FilingProfile | null,
  defaults: Partial<FilingProfile> = {},
): FilingProfile {
  const result = { ...blankFilingProfile, ...defaults, ...saved };
  for (const [key, value] of Object.entries(defaults)) {
    if (
      typeof value === 'string' &&
      !String(result[key as keyof FilingProfile] || '').trim()
    ) {
      Object.assign(result, { [key]: value });
    }
  }
  return result;
}
export function defaultFilingPeriod(
  frequency: string = 'monthly',
  now = new Date(),
): string {
  const year = now.getFullYear();
  const month = now.getMonth();
  const end = new Date(
    year,
    frequency === 'quarterly' ? Math.floor(month / 3) * 3 : month,
    0,
  );
  const periods = filingPeriods(frequency);
  const completed =
    frequency === 'quarterly'
      ? `${end.getFullYear()}-Q${Math.floor(end.getMonth() / 3) + 1}`
      : `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}`;
  if (completed < periods[0]) return periods[0];
  return completed > periods[periods.length - 1]
    ? periods[periods.length - 1]
    : completed;
}
export const filingPeriods = (frequency: string = 'monthly') =>
  [2026, 2027].flatMap((year) =>
    frequency === 'quarterly'
      ? [1, 2, 3, 4].map((q) => `${year}-Q${q}`)
      : Array.from(
          { length: 12 },
          (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`,
        ),
  );

export function initialFilingPeriod(
  profile?: FilingProfile | null,
  now = new Date(),
) {
  const period = defaultFilingPeriod(profile?.frequency, now);
  const registration = profile?.effectiveFrom?.slice(0, 7);
  return profile?.status === 'payer' &&
    profile.frequency === 'monthly' &&
    registration &&
    registration > period &&
    filingPeriods().includes(registration)
    ? registration
    : period;
}
