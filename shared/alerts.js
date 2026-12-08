// Herinneringen (SPEC 5r): een eigen onderdeel naast taken en notities, zoals een herinneringen-app. Geen taak om af te vinken,
// maar een melding op een tijdstip: eenmalig, of herhaald volgens een regel (elk uur, elke dag, week, maand of jaar, op gekozen
// weekdagen, op gekozen datums van de maand, of de tweede dinsdag van de maand), met een einddatum, een vooraankondiging en labels.
// Gedeeld door de server (controle en pushmeldingen), de reducer, de demo, de web-app en de desktop-app; de Android-app rekent
// hetzelfde in Kotlin na (core/AlertRules.kt), met dezelfde gevallen getest (android/app/src/test/resources/alert-vectors.json).
//
// Tijden zijn zwevend ('YYYY-MM-DDTHH:MM', zonder tijdzone), zoals de datum van een taak: negen uur is negen uur op de klok van
// waar je bent. Alle rekenwerk gebeurt op die kloktijd (een "uur later" is een uur later op de klok), pas bij het inplannen wordt
// het een echt tijdstip (shared/reminders.js, floatingToEpoch).
//
// Een herinnering heeft een begin (`at`): de eerste keer, of het ankerpunt van de herhaling. De keren zijn alle momenten vanaf het
// begin die bij de regel passen, met de tijd van het begin; begint een herhaling "op maandag en woensdag" op een dinsdag, dan is de
// eerste keer de woensdag erna. `until` (een datum, tot en met) sluit een herhaling af. `skip_until` (zwevend) slaat alles vóór dat
// moment over: dat is "Overslaan" (de volgende keer niet). `done_at` (een tijdstip) is "Klaar": de hele herinnering is afgerond.
// Een eenmalige herinnering die voorbij is, of een herhaling zonder volgende keer, is "afgelopen": ze staat dan bij Voltooid, zonder
// dat iemand iets hoeft te doen. Zo verandert het afgaan van een melding niets op de server, en kunnen alle apparaten tegelijk
// meldingen geven zonder elkaar in de weg te zitten.

export const ALERT_FREQS = Object.freeze(['hourly', 'daily', 'weekly', 'monthly', 'yearly']);
export const ALERT_LIMITS = Object.freeze({ title: 200, description: 4000, interval: 999, advance: 60 * 24 * 7 });
/** Zoveel herinneringen kan iemand hebben (gelijk aan LIMITS.alertsPerUser op de server). */
export const MAX_ALERTS_PER_USER = 5000;
/** De keuzes voor een vooraankondiging, in minuten vóór elke keer. */
export const ALERT_ADVANCE_PRESETS = Object.freeze([5, 10, 15, 30, 60, 120, 180, 360, 1440, 2880, 10080]);
/** De nde weekdag van de maand: eerste tot en met vierde, of de laatste (-1). */
export const ALERT_NTH = Object.freeze([1, 2, 3, 4, -1]);

const FLOATING = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN_YEAR = 2000;
const MAX_YEAR = 2200;
const DAY_MIN = 1440;
const GUARD = 5000; // zoveel stappen zoekt een berekening hooguit; een regel die nooit past, geeft daarna null

// ---------- controle ----------

/** Controle van een zwevend tijdstip ('YYYY-MM-DDTHH:MM', een bestaande datum in 2000-2200). Geeft een melding of null. */
export function alertAtCheck(v) {
  const m = FLOATING.exec(String(v));
  if (!m) return 'moet een datum met tijd zijn (JJJJ-MM-DDTHH:MM)';
  const [, y, mo, d, h, mi] = m.map(Number);
  if (!realDate(y, mo, d) || h > 23 || mi > 59) return 'bestaat niet';
  if (y < MIN_YEAR || y > MAX_YEAR) return `valt buiten ${MIN_YEAR}-${MAX_YEAR}`;
  return null;
}

/** Controle van `until` ('YYYY-MM-DD', een bestaande datum in 2000-2200). */
export function alertUntilCheck(v) {
  const m = DAY.exec(String(v));
  if (!m) return 'moet een datum zijn (JJJJ-MM-DD)';
  const [, y, mo, d] = m.map(Number);
  if (!realDate(y, mo, d)) return 'bestaat niet';
  if (y < MIN_YEAR || y > MAX_YEAR) return `valt buiten ${MIN_YEAR}-${MAX_YEAR}`;
  return null;
}

/** Controle van `done_at`: een tijdstip (ISO 8601). */
export const alertDoneCheck = (v) => (typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? null : 'moet een tijdstip zijn');

const isDayList = (v, min, max) => Array.isArray(v) && v.length > 0 && v.length <= max - min + 1
  && v.every((x) => Number.isInteger(x) && x >= min && x <= max) && new Set(v).size === v.length;

/**
 * Controle van de herhaling (`repeat`): null (eenmalig) of `{ freq, interval?, byweekday?, bymonthday?, nth? }`.
 * - `freq`: hourly, daily, weekly, monthly of yearly; `interval`: elke zoveelste (1-999, standaard 1).
 * - `byweekday` (ISO-weekdagen, 1 = maandag): bij hourly alleen op die dagen, bij weekly op die dagen van de week, bij monthly met
 *   `nth` precies één weekdag ("de tweede dinsdag", `nth: 2`; de laatste: `nth: -1`).
 * - `bymonthday` (1-31): bij monthly op die datums; een datum die een maand niet heeft (de 31e in april), valt die maand weg.
 */
export function alertRepeatCheck(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return 'moet een object zijn';
  for (const key of Object.keys(v)) if (!['freq', 'interval', 'byweekday', 'bymonthday', 'nth'].includes(key)) return `onbekend veld "${key.slice(0, 30)}"`;
  if (!ALERT_FREQS.includes(v.freq)) return `freq: kies uit ${ALERT_FREQS.join(', ')}`;
  if (v.interval !== undefined && (!Number.isInteger(v.interval) || v.interval < 1 || v.interval > ALERT_LIMITS.interval)) return `interval moet 1-${ALERT_LIMITS.interval} zijn`;
  const days = v.byweekday;
  const dates = v.bymonthday;
  if (days !== undefined && !isDayList(days, 1, 7)) return 'byweekday moet een lijst van verschillende weekdagen 1-7 zijn';
  if (dates !== undefined && !isDayList(dates, 1, 31)) return 'bymonthday moet een lijst van verschillende dagen 1-31 zijn';
  if (v.nth !== undefined && !ALERT_NTH.includes(v.nth)) return 'nth moet 1, 2, 3, 4 of -1 zijn';
  if (days !== undefined && !['hourly', 'weekly', 'monthly'].includes(v.freq)) return 'byweekday kan alleen bij hourly, weekly of monthly';
  if (dates !== undefined && v.freq !== 'monthly') return 'bymonthday kan alleen bij monthly';
  if (v.freq === 'monthly') {
    if (v.nth !== undefined && (days === undefined || days.length !== 1)) return 'nth hoort bij precies één weekdag';
    if (v.nth === undefined && days !== undefined) return 'byweekday hoort bij monthly alleen met nth';
    if (v.nth !== undefined && dates !== undefined) return 'nth en bymonthday sluiten elkaar uit';
  } else if (v.nth !== undefined) return 'nth kan alleen bij monthly';
  return null;
}

/** Controle van `advance` (minuten vóór elke keer): 1 tot een week. */
export const alertAdvanceCheck = (v) => (Number.isInteger(v) && v >= 1 && v <= ALERT_LIMITS.advance ? null : `moet 1-${ALERT_LIMITS.advance} minuten zijn`);

// ---------- rekenen met kloktijd ----------
//
// Een zwevend tijdstip wordt een aantal minuten sinds 1970 "op de klok" (alsof het UTC is); een dag een dagnummer. Zo zijn er
// geen tijdzones en geen zomertijd in het spel, en rekenen JavaScript en Kotlin precies hetzelfde.

function realDate(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1) return false;
  return d <= daysIn(y, mo);
}
const daysIn = (y, mo) => new Date(Date.UTC(y, mo, 0)).getUTCDate(); // mo: 1-12
const pad = (n) => String(n).padStart(2, '0');

/** Zwevend tijdstip naar minuten op de klok, of null. */
export function clockMinutes(floating) {
  if (alertAtCheck(floating) !== null) return null;
  const [, y, mo, d, h, mi] = FLOATING.exec(floating).map(Number);
  return Date.UTC(y, mo - 1, d, h, mi) / 60_000;
}

/** Minuten op de klok naar een zwevend tijdstip. */
export function fromClockMinutes(min) {
  const t = new Date(min * 60_000);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
}

/** ISO-weekdag (1 = maandag … 7 = zondag) van een dagnummer. 1 januari 1970 was een donderdag. */
const weekdayOf = (dayNum) => ((((dayNum + 3) % 7) + 7) % 7) + 1;
const dayNumber = (y, mo, d) => Date.UTC(y, mo - 1, d) / 86_400_000;
const ymdOf = (dayNum) => {
  const t = new Date(dayNum * 86_400_000);
  return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
};

/** De dag (1-31) van de `nth`-de weekdag `wd` in een maand (nth -1: de laatste). */
function nthWeekday(y, mo, wd, nth) {
  if (nth === -1) {
    const last = daysIn(y, mo);
    const back = (weekdayOf(dayNumber(y, mo, last)) - wd + 7) % 7;
    return last - back;
  }
  const first = (wd - weekdayOf(dayNumber(y, mo, 1)) + 7) % 7 + 1;
  return first + (nth - 1) * 7; // de eerste tot en met de vierde bestaat altijd
}

/**
 * De eerste keer van de regel op of na `from` (minuten op de klok), vanaf het begin `start` (ook minuten); null als er (binnen de
 * zoekgrens) geen is. Zonder regel is het begin de enige keer.
 */
function firstFrom(start, rule, from) {
  const f = Math.max(start, from);
  if (!rule) return start >= from ? start : null;
  const n = Number.isInteger(rule.interval) && rule.interval >= 1 ? rule.interval : 1;
  const tod = ((start % DAY_MIN) + DAY_MIN) % DAY_MIN;
  const startDay = Math.floor(start / DAY_MIN);
  const [sy, sm, sd] = ymdOf(startDay);
  switch (rule.freq) {
    case 'hourly': case 'daily': {
      const step = (rule.freq === 'hourly' ? 60 : DAY_MIN) * n;
      let k = Math.max(0, Math.ceil((f - start) / step));
      const days = rule.freq === 'hourly' && Array.isArray(rule.byweekday) ? new Set(rule.byweekday) : null;
      for (let i = 0; i < GUARD; i++, k++) {
        const t = start + k * step;
        if (!days || days.has(weekdayOf(Math.floor(t / DAY_MIN)))) return t;
      }
      return null;
    }
    case 'weekly': {
      if (!Array.isArray(rule.byweekday)) {
        const step = 7 * DAY_MIN * n;
        return start + Math.max(0, Math.ceil((f - start) / step)) * step;
      }
      const days = new Set(rule.byweekday);
      const firstMonday = startDay - (weekdayOf(startDay) - 1);
      let day = Math.floor(f / DAY_MIN);
      if (day * DAY_MIN + tod < f) day += 1;
      // spring naar de eerste week die meedoet (elke n-de week, geteld vanaf de week van het begin)
      for (let i = 0; i < GUARD; i++, day++) {
        const week = Math.floor((day - firstMonday) / 7);
        if (week % n !== 0) { day = firstMonday + (week + n - (week % n)) * 7 - 1; continue; }
        if (days.has(weekdayOf(day))) return day * DAY_MIN + tod;
      }
      return null;
    }
    case 'monthly': case 'yearly': {
      const months = rule.freq === 'yearly' ? 12 * n : n;
      const base = sy * 12 + (sm - 1);
      const [fy, fm] = ymdOf(Math.floor(f / DAY_MIN));
      let k = Math.max(0, Math.floor(((fy * 12 + (fm - 1)) - base) / months) - 1);
      for (let i = 0; i < GUARD; i++, k++) {
        const idx = base + k * months;
        const y = Math.floor(idx / 12);
        const mo = (idx % 12) + 1;
        if (y > MAX_YEAR + 1) return null;
        let candidates;
        if (rule.freq === 'yearly' || (!Array.isArray(rule.bymonthday) && rule.nth === undefined)) {
          candidates = [Math.min(sd, daysIn(y, mo))]; // de 31e in een korte maand: de laatste dag; 29 februari: de 28e
        } else if (Array.isArray(rule.bymonthday)) {
          candidates = [...rule.bymonthday].sort((a, b) => a - b).filter((d) => d <= daysIn(y, mo));
        } else {
          candidates = [nthWeekday(y, mo, rule.byweekday[0], rule.nth)];
        }
        for (const d of candidates) {
          const t = dayNumber(y, mo, d) * DAY_MIN + tod;
          if (t >= f) return t;
        }
      }
      return null;
    }
    default: return null;
  }
}

const untilMinutes = (until) => {
  if (alertUntilCheck(until) !== null) return null;
  const [, y, mo, d] = DAY.exec(until).map(Number);
  return (dayNumber(y, mo, d) + 1) * DAY_MIN - 1; // tot en met die dag
};

/** De regel als die geldig is, anders null (een onbekende of kapotte regel telt als eenmalig niet: dan gaat er niets af). */
const ruleOf = (alert) => (alert?.repeat ? (alertRepeatCheck(alert.repeat) === null ? alert.repeat : undefined) : null);

/**
 * De eerste keer op of na `from` (zwevend), met `skip_until` en `until` erbij; null als er geen meer is. `done_at` telt hier niet:
 * dat beslist wie dit gebruikt (een afgeronde herinnering gaat niet af).
 */
export function nextAlertAt(alert, from) {
  const start = clockMinutes(alert?.at);
  const rule = ruleOf(alert);
  const f = clockMinutes(from);
  if (start === null || rule === undefined || f === null) return null;
  const skip = alert.skip_until ? clockMinutes(alert.skip_until) : null;
  const t = firstFrom(start, rule, skip !== null ? Math.max(f, skip) : f);
  if (t === null) return null;
  if (rule && alert.until) {
    const end = untilMinutes(alert.until);
    if (end !== null && t > end) return null;
  }
  return fromClockMinutes(t);
}

/** De keren vanaf `from` tot en met `to` (zwevend), hooguit `max`. */
export function alertTimes(alert, from, to, max = 50) {
  const out = [];
  const end = clockMinutes(to);
  let next = from;
  while (out.length < max && next) {
    const at = nextAlertAt(alert, next);
    if (!at || clockMinutes(at) > end) break;
    out.push(at);
    next = fromClockMinutes(clockMinutes(at) + 1);
  }
  return out;
}

/** De keer na `at` (zwevend), of null. Voor "Overslaan": de volgende keer wordt deze. */
export function alertAfter(alert, at) {
  const m = clockMinutes(at);
  return m === null ? null : nextAlertAt(alert, fromClockMinutes(m + 1));
}

/** Telt een vooraankondiging af van een keer: het zwevende moment `advance` minuten eerder, of null. */
export function alertAdvanceAt(at, advance) {
  const m = clockMinutes(at);
  return m === null || !Number.isInteger(advance) || advance <= 0 ? null : fromClockMinutes(m - advance);
}

/**
 * Wat er tussen `from` en `to` (zwevend, beide tot en met) afgaat: de laatste keer en de laatste vooraankondiging in dat venster,
 * elk hooguit één (wie door een pauze meer keren mist, krijgt er één). Een afgeronde herinnering (Klaar) geeft niets.
 * `moment` is wanneer de melding afgaat, `at` de keer waar ze bij hoort.
 * @returns {{ kind: 'at' | 'advance', moment: string, at: string }[]}
 */
export function alertFiresBetween(alert, from, to) {
  if (!alert || alert.done_at) return [];
  const f = clockMinutes(from);
  const t = clockMinutes(to);
  if (f === null || t === null || t < f) return [];
  const out = [];
  const at = alertTimes(alert, from, to, 500).at(-1);
  if (at) out.push({ kind: 'at', moment: at, at });
  const adv = alert.advance;
  if (Number.isInteger(adv) && adv > 0) {
    const pre = alertTimes(alert, fromClockMinutes(f + adv), fromClockMinutes(t + adv), 500).at(-1);
    if (pre) out.push({ kind: 'advance', moment: fromClockMinutes(clockMinutes(pre) - adv), at: pre });
  }
  return out;
}

/**
 * De toestand van een herinnering nu (`now` zwevend): 'done' (Klaar gezet), 'ended' (geen volgende keer meer: eenmalig en voorbij,
 * of de herhaling is afgelopen) of 'active', met de volgende keer.
 * @returns {{ state: 'done' | 'ended' | 'active', next: string | null }}
 */
export function alertState(alert, now) {
  if (alert?.done_at) return { state: 'done', next: null };
  const next = nextAlertAt(alert, now);
  return next ? { state: 'active', next } : { state: 'ended', next: null };
}

// ---------- teksten (gelijk aan AlertReminders.describe op Android; bewaakt met alert-vectors.json) ----------

const DAYS_SHORT = { nl: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'], en: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] };
const DAYS_LONG = {
  nl: ['maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag', 'zondag'],
  en: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
};
const MONTHS_LONG = {
  nl: ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};

const ordinal = (n, lang) => {
  if (lang === 'nl') return `${n}e`;
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
  return `${n}${suffix}`;
};
const joinAnd = (items, lang) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')}${lang === 'nl' ? ' en ' : ' and '}${items.at(-1)}`);
function daysText(list, lang) {
  const sorted = [...list].sort((a, b) => a - b).join(',');
  if (sorted === '1,2,3,4,5') return lang === 'nl' ? 'op werkdagen' : 'on weekdays';
  if (sorted === '6,7') return lang === 'nl' ? 'in het weekend' : 'on weekends';
  return (lang === 'nl' ? 'op ' : 'on ') + [...list].sort((a, b) => a - b).map((d) => DAYS_SHORT[lang][d - 1]).join(', ');
}

/**
 * De herhaling in woorden: "Eenmalig", "Elke 2 weken op di, do", "Every month on the second Tuesday". Voor de dag van de maand en
 * van het jaar telt het begin (`alert.at`). Een regel die niet klopt: "Herhaalt" / "Repeats".
 * @param {{ at: string, repeat?: object | null }} alert
 * @param {'nl' | 'en'} lang
 */
export function describeRepeat(alert, lang = 'nl') {
  const L = lang === 'en' ? 'en' : 'nl';
  const nl = L === 'nl';
  const rule = alert?.repeat;
  if (!rule) return nl ? 'Eenmalig' : 'Once';
  if (alertRepeatCheck(rule) !== null) return nl ? 'Herhaalt' : 'Repeats';
  const n = rule.interval ?? 1;
  const startMin = clockMinutes(alert.at);
  const start = startMin === null ? null : ymdOf(Math.floor(startMin / DAY_MIN));
  switch (rule.freq) {
    case 'hourly': {
      const base = nl ? (n === 1 ? 'Elk uur' : `Elke ${n} uur`) : (n === 1 ? 'Every hour' : `Every ${n} hours`);
      return rule.byweekday ? `${base}, ${daysText(rule.byweekday, L)}` : base;
    }
    case 'daily': return nl ? (n === 1 ? 'Elke dag' : `Elke ${n} dagen`) : (n === 1 ? 'Every day' : `Every ${n} days`);
    case 'weekly': {
      const base = nl ? (n === 1 ? 'Elke week' : `Elke ${n} weken`) : (n === 1 ? 'Every week' : `Every ${n} weeks`);
      return rule.byweekday ? `${base} ${daysText(rule.byweekday, L)}` : base;
    }
    case 'monthly': {
      const base = nl ? (n === 1 ? 'Elke maand' : `Elke ${n} maanden`) : (n === 1 ? 'Every month' : `Every ${n} months`);
      if (rule.nth !== undefined) {
        const word = rule.nth === -1 ? (nl ? 'laatste' : 'last') : (nl ? ['eerste', 'tweede', 'derde', 'vierde'] : ['first', 'second', 'third', 'fourth'])[rule.nth - 1];
        return `${base} ${nl ? 'op de' : 'on the'} ${word} ${DAYS_LONG[L][rule.byweekday[0] - 1]}`;
      }
      if (rule.bymonthday) return `${base} ${nl ? 'op de' : 'on the'} ${joinAnd([...rule.bymonthday].sort((a, b) => a - b).map((d) => ordinal(d, L)), L)}`;
      return start ? `${base} ${nl ? 'op de' : 'on the'} ${ordinal(start[2], L)}` : base;
    }
    case 'yearly': {
      const base = nl ? (n === 1 ? 'Elk jaar' : `Elke ${n} jaar`) : (n === 1 ? 'Every year' : `Every ${n} years`);
      if (!start) return base;
      return nl ? `${base} op ${start[2]} ${MONTHS_LONG.nl[start[1] - 1]}` : `${base} on ${MONTHS_LONG.en[start[1] - 1]} ${start[2]}`;
    }
    default: return nl ? 'Herhaalt' : 'Repeats';
  }
}

/** Een duur in woorden: "5 minuten", "1 uur", "2 dagen" / "5 minutes", "1 hour", "2 days" (vooraankondiging, sluimeren). */
export function durationText(minutes, lang = 'nl') {
  const nl = lang !== 'en';
  if (minutes % 1440 === 0) { const d = minutes / 1440; return nl ? (d === 1 ? '1 dag' : `${d} dagen`) : (d === 1 ? '1 day' : `${d} days`); }
  if (minutes % 60 === 0) { const h = minutes / 60; return nl ? `${h} uur` : (h === 1 ? '1 hour' : `${h} hours`); }
  return nl ? (minutes === 1 ? '1 minuut' : `${minutes} minuten`) : (minutes === 1 ? '1 minute' : `${minutes} minutes`);
}

/** De keuzes voor sluimeren, zoals in een herinneringen-app: 5, 10, 15, 30 en 45 minuten, 1, 2, 3 en 6 uur, en een dag. */
export const ALERT_SNOOZE_CHOICES = Object.freeze([5, 10, 15, 30, 45, 60, 120, 180, 360, 1440]);

/** Een eenmalige herinnering, of een herhaling? */
export const isRepeating = (alert) => Boolean(alert?.repeat);

/** De korte kop van een melding: de titel, of anders de eerste regel van de beschrijving. */
export function alertHeadline(alert, max = 120) {
  const own = String(alert?.title ?? '').trim();
  if (own) return own.slice(0, max);
  return (String(alert?.description ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '').slice(0, max);
}
