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

export function periodDates(period: string) {
  const [year, part] = period.split('-');
  const quarter = part.startsWith('Q');
  const month = quarter ? (Number(part.slice(1)) - 1) * 3 : Number(part) - 1;
  return {
    from: new Date(Number(year), month, 1),
    to: new Date(Number(year), month + (quarter ? 3 : 1), 0),
  };
}

export type FilingSchedule = Pick<FilingProfile, 'frequency' | 'effectiveFrom'>;

export function periodForDate(date: string, frequency: FilingSchedule['frequency']) {
  if (frequency === 'monthly') return date.slice(0, 7);
  return date.slice(0, 4) + '-Q' + Math.ceil(Number(date.slice(5, 7)) / 3);
}

export function periodLabel(period: string, language: string) {
  if (period.includes('-Q')) {
    const quarter = period.slice(-1);
    return (language.startsWith('cs') ? quarter + '. čtvrtletí ' : 'Q' + quarter + ' ') + period.slice(0, 4);
  }
  const label = new Intl.DateTimeFormat(language, { month: 'long', year: 'numeric' }).format(periodDates(period).from);
  return label.charAt(0).toLocaleUpperCase(language) + label.slice(1);
}

export function availableFilingPeriods(profile?: FilingSchedule | null) {
  const periods = filingPeriods(profile?.frequency);
  if (!profile?.effectiveFrom) return periods;
  const start = new Date(`${profile.effectiveFrom}T00:00:00`);
  // Keep the month or quarter containing the registration day.
  return periods.filter((period) => periodDates(period).to >= start);
}

export function initialFilingPeriod(
  profile?: FilingProfile | null,
  now = new Date(),
) {
  const period = defaultFilingPeriod(profile?.frequency, now);
  const available = availableFilingPeriods(profile);
  return available.includes(period) ? period : (available[0] ?? '');
}
