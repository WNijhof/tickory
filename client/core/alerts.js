// Het onderdeel Herinneringen (SPEC 5r): losse herinneringen, los van taken, zoals in een herinneringen-app. Geen
// afvinklijst: een herinnering gaat af op haar tijd (en herhaalt eventueel), en je sluit of sluimert de melding. Dit bestand rekent
// alleen (lijsten, groepen, snelle tijden); het scherm staat in ui/alerts.js, het venster om te bewerken in ui/alertEditor.js.
//
// Afgaan verandert niets aan een herinnering: de toestand volgt uit de regel (shared/alerts.js). "Klaar" (done_at) en "Volgende
// overslaan" (skip_until) gaan naar de server en gelden op al je apparaten.

import { alertAfter, alertHeadline, alertState, clockMinutes, fromClockMinutes, isRepeating, nextAlertAt } from '../../shared/alerts.js';
import { addDays, clockText, formatDate, nowString, todayString } from './format.js';

/** Van jezelf? (Een herinnering is privé; voor de zekerheid alleen die van jezelf tonen.) */
export const isMyAlert = (alert, userId) => !userId || !alert.owner_id || alert.owner_id === userId;

/** Het tijdstip van nu als zwevende tijd ('YYYY-MM-DDTHH:MM') op het apparaat. */
export const nowFloating = (date = new Date()) => nowString(date);

const norm = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();

function matches(alert, view, q) {
  if (norm(alert.title).includes(q) || norm(alert.description).includes(q)) return true;
  return (alert.labels ?? []).some((id) => norm(view.labels?.get(id)?.name).includes(q));
}

/**
 * De herinneringen voor het scherm.
 * - `scope` 'active': die nog een keer afgaan, op volgorde van de volgende keer;
 * - `scope` 'done': afgerond of afgelopen (eenmalig en voorbij, of na de einddatum), het laatst afgeronde bovenaan.
 * @param {{ alerts: Map<string, object>, labels?: Map<string, object> }} view
 * @param {{ scope?: 'active' | 'done', query?: string, labelId?: string | null, now: string, userId?: string | null }} options
 * @returns {{ alert: object, state: 'active' | 'ended' | 'done', next: string | null }[]}
 */
export function alertList(view, { scope = 'active', query = '', labelId = null, now, userId = null }) {
  const q = norm(query.trim());
  const out = [];
  for (const alert of view.alerts?.values() ?? []) {
    if (!isMyAlert(alert, userId)) continue;
    const { state, next } = alertState(alert, now);
    if ((scope === 'done') !== (state !== 'active')) continue;
    if (labelId && !(alert.labels ?? []).includes(labelId)) continue;
    if (q && !matches(alert, view, q)) continue;
    out.push({ alert, state, next });
  }
  const byTitle = (a, b) => alertHeadline(a.alert).localeCompare(alertHeadline(b.alert)) || (a.alert.id < b.alert.id ? -1 : 1);
  if (scope === 'done') {
    const key = (x) => x.alert.done_at ?? x.alert.until ?? x.alert.at;
    out.sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : byTitle(a, b)));
  } else {
    out.sort((a, b) => (a.next < b.next ? -1 : a.next > b.next ? 1 : byTitle(a, b)));
  }
  return out;
}

/**
 * De actieve herinneringen in groepen, zoals in een herinneringen-app: Vandaag, Morgen, De komende 7 dagen, Later.
 * @returns {{ key: 'today' | 'tomorrow' | 'week' | 'later', items: ReturnType<typeof alertList> }[]} alleen groepen met iets erin
 */
export function alertGroups(items, now) {
  const today = now.slice(0, 10);
  const tomorrow = addDays(today, 1);
  const week = addDays(today, 7);
  const groups = { today: [], tomorrow: [], week: [], later: [] };
  for (const item of items) {
    const day = (item.next ?? '').slice(0, 10);
    if (day <= today) groups.today.push(item);
    else if (day === tomorrow) groups.tomorrow.push(item);
    else if (day < week) groups.week.push(item);
    else groups.later.push(item);
  }
  return Object.entries(groups).filter(([, list]) => list.length > 0).map(([key, list]) => ({ key, items: list }));
}

/** Hoeveel er nog afgaan en hoeveel er klaar of afgelopen zijn (voor de zijbalk). */
export function alertCounts(view, now, userId = null) {
  let active = 0;
  let done = 0;
  for (const alert of view.alerts?.values() ?? []) {
    if (!isMyAlert(alert, userId)) continue;
    if (alertState(alert, now).state === 'active') active += 1;
    else done += 1;
  }
  return { active, done };
}

/** De labels op je actieve herinneringen, met hoeveel, op naam (voor de zijbalk zolang je in Herinneringen bent). */
export function alertLabels(view, now, userId = null) {
  const count = new Map();
  for (const alert of view.alerts?.values() ?? []) {
    if (!isMyAlert(alert, userId) || alertState(alert, now).state !== 'active') continue;
    for (const id of alert.labels ?? []) if (view.labels?.has(id)) count.set(id, (count.get(id) ?? 0) + 1);
  }
  return [...count].map(([id, n]) => ({ label: view.labels.get(id), count: n })).sort((a, b) => a.label.name.localeCompare(b.label.name));
}

/** Een zwevend tijdstip als tekst: "vandaag 09:00", "morgen 14:30", "do 19 nov 08:00". */
export function whenText(floating, today = todayString()) {
  if (!floating) return '';
  return `${formatDate(floating.slice(0, 10), today)} ${clockText(floating.slice(11, 16))}`;
}

/**
 * Wat "Volgende overslaan" doet: de eerstvolgende keer (op of na `now`) overslaan. Geeft `{ skipped, skip_until, next }` (de keer
 * die vervalt, de waarde voor de server en de keer die dan komt), of null als er geen volgende keer is of het geen herhaling is.
 */
export function skipNext(alert, now) {
  if (!isRepeating(alert) || alert.done_at) return null;
  const skipped = nextAlertAt(alert, now);
  if (!skipped) return null;
  const skipUntil = fromClockMinutes(clockMinutes(skipped) + 1);
  return { skipped, skip_until: skipUntil, next: alertAfter(alert, skipped) };
}

/** Rondt een tijdstip (minuten op de klok) naar boven af op hele vijf minuten. */
const roundUp5 = (min) => Math.ceil(min / 5) * 5;

/**
 * Snelle keuzes voor het tijdstip in het venster, zoals in een herinneringen-app: over 10 minuten, over een uur, vanavond om 20:00
 * (alleen als dat nog minstens een half uur weg is), morgenochtend om 09:00, en volgende week maandag om 09:00.
 * @param {string} now zwevend tijdstip
 * @returns {{ key: 'in10' | 'in60' | 'tonight' | 'tomorrow' | 'monday', at: string }[]}
 */
export function quickStarts(now) {
  const m = clockMinutes(now);
  if (m === null) return [];
  const today = now.slice(0, 10);
  const out = [
    { key: 'in10', at: fromClockMinutes(roundUp5(m + 10)) },
    { key: 'in60', at: fromClockMinutes(roundUp5(m + 60)) },
  ];
  const tonight = `${today}T20:00`;
  if (clockMinutes(tonight) - m >= 30) out.push({ key: 'tonight', at: tonight });
  out.push({ key: 'tomorrow', at: `${addDays(today, 1)}T09:00` });
  const weekday = ((Math.floor(m / 1440) + 3) % 7) + 1; // ISO: 1 = maandag
  out.push({ key: 'monday', at: `${addDays(today, 8 - weekday)}T09:00` });
  return out;
}

/**
 * Het standaardtijdstip voor een nieuwe herinnering: het volgende hele uur, maar minstens een kwartier vanaf nu (zoals een
 * herinneringen-app een nieuwe herinnering vooraf invult).
 */
export function defaultStart(now) {
  const m = clockMinutes(now);
  if (m === null) return now;
  let at = Math.ceil(m / 60) * 60;
  if (at - m < 15) at += 60;
  return fromClockMinutes(at);
}

/** `#alert=<id>` (een melding, de Android-app of de desktop-app): het id, of null. */
export function alertIdFromHash(hash) {
  const m = /^#alert=([A-Za-z0-9_-]{8,40})$/.exec(hash ?? '');
  return m ? m[1] : null;
}

/** De route `{ type: 'alerts', id }` als keuze voor de lijst: 'done', 'label:<id>', of anders de actieve. */
export function scopeOfAlertRoute(route) {
  const id = route?.id ?? '';
  if (id === 'done') return { scope: 'done', labelId: null };
  if (typeof id === 'string' && id.startsWith('label:')) return { scope: 'active', labelId: id.slice(6) };
  return { scope: 'active', labelId: null };
}
