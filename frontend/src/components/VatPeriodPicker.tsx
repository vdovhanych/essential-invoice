import { CalendarDays } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { FilingProfile, FilingType } from '../types/vatFiling';
import { formatDate } from '../utils/format';
import {
  availableFilingPeriods,
  filingPeriods,
  periodDates,
} from '../utils/vatFilingForm';

interface Props {
  profile: Pick<FilingProfile, 'frequency' | 'effectiveFrom' | 'status'>;
  period: string;
  type: FilingType;
  disabled: boolean;
  onChange: (period: string) => void;
}

export default function VatPeriodPicker({
  profile,
  period,
  type,
  disabled,
  onChange,
}: Props) {
  const { t, i18n } = useTranslation('vat');
  const name = useId();
  const year = period.slice(0, 4);
  const quarterly = profile?.frequency === 'quarterly';
  const available = availableFilingPeriods(profile);
  const years = [...new Set(available.map((p) => p.slice(0, 4)))];
  const choices = filingPeriods(profile?.frequency).filter((p) =>
    p.startsWith(year),
  );
  const months = new Intl.DateTimeFormat(i18n.language, { month: 'long' });
  const label = (p: string) => {
    if (quarterly) return t('quarter', { number: p.slice(-1) });
    const month = months.format(periodDates(p).from);
    return month.charAt(0).toLocaleUpperCase(i18n.language) + month.slice(1);
  };
  const { from, to } = periodDates(period);
  const registration = profile?.effectiveFrom
    ? new Date(`${profile.effectiveFrom}T00:00:00`)
    : null;
  // Only the return uses partial dates. The two statements keep the full period.
  const startsHere =
    type === 'DPHDP3' &&
    registration &&
    registration >= from &&
    registration <= to;
  const start = startsHere ? registration : from;

  function changeYear(nextYear: string) {
    const samePeriod = nextYear + period.slice(4);
    const next = available.includes(samePeriod)
      ? samePeriod
      : available.find((p) => p.startsWith(nextYear));
    if (next && next !== period) onChange(next);
  }

  return (
    <fieldset disabled={disabled} className="@container min-w-0 space-y-4">
      <legend className="sr-only">{t('period')}</legend>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex items-center gap-3"
          aria-live="polite"
          aria-atomic="true"
        >
          <div className="shrink-0 rounded-xl bg-accent-tint p-2.5 text-accent-link">
            <CalendarDays className="size-5" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h2 className="text-lg font-semibold text-text">
                {label(period)} {year}
              </h2>
              {startsHere && profile?.status === 'payer' && (
                <span className="rounded-full bg-accent-tint px-2 py-1 text-xs font-medium text-accent-link">
                  {t('firstReturn')}
                </span>
              )}
            </div>
            <p className="text-sm tabular-nums text-text-secondary">
              {formatDate(start)} – {formatDate(to)}
            </p>
          </div>
        </div>
        {years.length > 1 && (
          <div
            className="flex rounded-xl bg-surface-sunken p-1"
            role="group"
            aria-label={t('year')}
          >
            {years.map((y) => (
              <button
                key={y}
                type="button"
                aria-pressed={year === y}
                onClick={() => changeYear(y)}
                className={`min-h-10 rounded-lg px-4 text-sm font-medium tabular-nums focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 ${
                  year === y
                    ? 'bg-surface text-accent-link shadow-sm'
                    : 'text-text-secondary hover:text-text'
                }`}
              >
                {y}
              </button>
            ))}
          </div>
        )}
      </div>
      <div
        className={`grid gap-1 rounded-xl bg-surface-sunken p-1 ${
          quarterly
            ? 'grid-cols-2 @min-[30rem]:grid-cols-4'
            : 'grid-cols-3 @min-[36rem]:grid-cols-6 @min-[66rem]:grid-cols-12'
        }`}
      >
        {choices.map((p) => (
          <label key={p} className="relative">
            <input
              type="radio"
              name={name}
              value={p}
              aria-label={`${label(p)} ${year}`}
              className="peer sr-only"
              checked={p === period}
              disabled={!available.includes(p)}
              onChange={() => onChange(p)}
            />
            <span className="flex min-h-11 cursor-pointer items-center justify-center rounded-lg text-xs font-medium text-text-secondary transition-colors hover:bg-surface peer-checked:bg-accent peer-checked:text-white peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent peer-disabled:pointer-events-none peer-disabled:opacity-40 @min-[18rem]:text-[13px]">
              {label(p)}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
