// Wat de pop-up van een losse herinnering (Herinneringen, SPEC 5r) laat zien, zoals de pop-up in de Android-app: een kop (Herinnering,
// of Vooraankondiging over zoveel), de titel, wanneer, de beschrijving, de herhaling met de volgende keer, de labels, en of Volgende
// overslaan en Afronden kunnen. Zuiver: alleen gegevens en tekst, te testen zonder Electron. Het venster zelf staat in pages/alert.*.
import { ALERT_SNOOZE_CHOICES, alertAfter, alertHeadline, clockMinutes, describeRepeat, durationText, fromClockMinutes, isRepeating, nextAlertAt } from '../shared/alerts.js';

const MONTHS = {
  nl: ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};
const WEEKDAYS = { nl: ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'], en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] };
const WORDS = {
  nl: { today: 'vandaag', tomorrow: 'morgen', yesterday: 'gisteren' },
  en: { today: 'today', tomorrow: 'tomorrow', yesterday: 'yesterday' },
};
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const dayNumber = (day) => {
  const m = DAY.exec(day ?? '');
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000 : null;
};

/** Een dag in woorden ten opzichte van `today` (beide 'JJJJ-MM-DD'): vandaag, morgen, gisteren, of "di 16 dec" (met het jaar als dat anders is). */
export function dayText(day, today, lang = 'nl') {
  const l = lang === 'en' ? 'en' : 'nl';
  const n = dayNumber(day);
  const t = dayNumber(today);
  if (n === null) return String(day ?? '');
  if (t !== null && n - t === 0) return WORDS[l].today;
  if (t !== null && n - t === 1) return WORDS[l].tomorrow;
  if (t !== null && n - t === -1) return WORDS[l].yesterday;
  const [y, mo, d] = day.split('-').map(Number);
  const weekday = WEEKDAYS[l][new Date(Date.UTC(y, mo - 1, d)).getUTCDay()];
  const year = today && today.slice(0, 4) !== day.slice(0, 4) ? ` ${y}` : '';
  return l === 'en' ? `${weekday} ${MONTHS.en[mo - 1]} ${d}${year}` : `${weekday} ${d} ${MONTHS.nl[mo - 1]}${year}`;
}

/** Een zwevend tijdstip ('JJJJ-MM-DDTUU:MM') in woorden: "vandaag 14:30", "morgen 09:00", "di 16 dec 09:00". */
export function whenText(floating, today, lang = 'nl') {
  if (typeof floating !== 'string' || floating.length < 16) return '';
  return `${dayText(floating.slice(0, 10), today, lang)} ${floating.slice(11, 16)}`;
}

/** De keer die "Volgende overslaan" overslaat: bij de keer zelf de keer daarna, bij een vooraankondiging de keer waar die bij hoort. */
export function skipTarget(alert, item) {
  if (!alert || !isRepeating(alert) || alert.done_at || !item?.occurrence) return null;
  return item.advance ? nextAlertAt(alert, item.occurrence) : alertAfter(alert, item.occurrence);
}

/** skip_until voor het overslaan van `target`: één minuut erna (zoals de web-app en de Android-app). */
export const skipUntilFor = (target) => {
  const m = clockMinutes(target);
  return m === null ? null : fromClockMinutes(m + 1);
};

/** De keuzes voor Sluimeren: de standaard (Instellingen › Algemeen) apart, en de vaste keuzes zonder die. */
export function snoozeChoices(standard) {
  const minutes = Number.isInteger(standard) && standard > 0 ? standard : 10;
  return { standard: minutes, others: ALERT_SNOOZE_CHOICES.filter((m) => m !== minutes) };
}

/**
 * Wat de pop-up toont voor één melding.
 * @param {object} item uit planAlertReminders / planAlertSnoozes: { key, alertId, advance, title, moment, occurrence }
 * @param {object | null} sync de gegevens van de app (alerts, labels)
 * @param {string} nowFloating nu, zwevend in de tijdzone van je instellingen
 * @param {string} lang 'nl' of 'en'
 * @param {(key: string, vars?: object) => string} t de teksten van de desktop-app (lib/i18n.mjs)
 */
export function popupView(item, sync, nowFloating, lang, t) {
  const today = String(nowFloating ?? '').slice(0, 10);
  const alert = (sync?.alerts ?? []).find((a) => a && a.id === item.alertId && !a.is_deleted) ?? null;
  const title = (alert && alertHeadline(alert, 300)) || item.title || t('alertHeader');
  const header = item.advance
    ? (alert && Number.isInteger(alert.advance) ? t('alertAdvanceIn', { duration: durationText(alert.advance, lang) }) : t('alertAdvance'))
    : t('alertHeader');
  const description = String(alert?.description ?? item.description ?? '').trim();
  const repeating = Boolean(alert && isRepeating(alert));
  let repeat = null;
  let next = null;
  if (repeating) {
    const rule = describeRepeat(alert, lang);
    repeat = t('alertRepeat', { rule: alert.until ? `${rule}, ${t('alertUntil', { date: dayText(alert.until, today, lang) })}` : rule });
    if (item.occurrence) {
      const after = alertAfter(alert, item.occurrence);
      next = after ? t('alertNext', { when: whenText(after, today, lang) }) : t('alertLast');
    }
  }
  const names = new Map((sync?.labels ?? []).filter((l) => l && !l.is_deleted).map((l) => [l.id, l.name]));
  const labels = (Array.isArray(alert?.labels) ? alert.labels : []).map((id) => names.get(id)).filter((n) => typeof n === 'string' && n.trim());
  const target = skipTarget(alert, item);
  return {
    key: item.key,
    alertId: item.alertId,
    header,
    title,
    when: item.occurrence ? t('alertScheduled', { when: whenText(item.occurrence, today, lang) }) : null,
    description: description && description !== title ? description : null,
    repeat,
    next,
    labels: labels.length > 0 ? t('alertLabels', { labels: labels.join(', ') }) : null,
    exists: Boolean(alert),
    canSkip: Boolean(target),
    skipWhen: target ? whenText(target, today, lang) : null,
    canComplete: repeating && !alert.done_at,
  };
}
