import { type BusinessHours, type LanguageCode, WEEKDAYS, type Weekday } from '@stratosfera/shared';

const DAY_LABELS: Readonly<Record<LanguageCode, Readonly<Record<Weekday, string>>>> = {
  hy: { mon: 'Երկ', tue: 'Երք', wed: 'Չրք', thu: 'Հնգ', fri: 'Ուրբ', sat: 'Շբթ', sun: 'Կիր' },
  ru: { mon: 'Пн', tue: 'Вт', wed: 'Ср', thu: 'Чт', fri: 'Пт', sat: 'Сб', sun: 'Вс' },
  en: { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' },
};

const CLOSED_LABEL: Readonly<Record<LanguageCode, string>> = {
  hy: 'փակ է',
  ru: 'выходной',
  en: 'closed',
};

/**
 * Compact weekly schedule, grouping consecutive identical days:
 * "Mon–Sat 10:00–20:00; Sun closed".
 */
export function formatBusinessHours(hours: BusinessHours, lang: LanguageCode): string {
  const labels = DAY_LABELS[lang];
  const groups: { from: Weekday; to: Weekday; value: string }[] = [];
  for (const day of WEEKDAYS) {
    const d = hours[day];
    const value = d.enabled ? `${d.open}–${d.close}` : CLOSED_LABEL[lang];
    const last = groups.at(-1);
    if (last?.value === value) last.to = day;
    else groups.push({ from: day, to: day, value });
  }
  return groups
    .map((g) => `${labels[g.from]}${g.from === g.to ? '' : `–${labels[g.to]}`} ${g.value}`)
    .join('; ');
}
