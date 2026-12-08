// Welke herinneringen de desktop-app zelf laat afgaan. Electron kent geen web-push, dus de app haalt (zoals de Android-app) de taken en
// herinneringen van de server en plant ze als gewone timers, met dezelfde regels als de server (shared/reminders.js): een absolute
// herinnering op haar tijdstip, een relatieve zoveel minuten vóór de taak met een tijd; alleen je eigen, alleen open taken. Daarnaast
// de herinneringen op je notities, je losse herinneringen (Herinneringen, voor de pop-up) en het ochtendoverzicht en de avondreview,
// zoals in de Android-app.
import { epochToFloating, floatingToEpoch, reminderMoment } from '../shared/reminders.js';
import { generalOf } from '../shared/general.js';
import { nextNoteReminder, noteHeadline } from '../shared/notes.js';
import { alertHeadline, alertTimes, clockMinutes, fromClockMinutes } from '../shared/alerts.js';

/** Zo ver vooruit plannen we (een nieuwe verversing plant de rest). */
export const HORIZON_MS = 26 * 60 * 60 * 1000;
/** Een herinnering die we net misten (de pc sliep), tonen we nog als ze niet ouder is dan dit. */
export const LATE_MS = 15 * 60 * 1000;

/**
 * @param {object} sync het antwoord van POST /api/v1/sync (met tasks, reminders, settings, me)
 * @param {number} now ms sinds 1970
 * @param {Set<string> | string[]} shown sleutels "herinnering|moment" die al getoond zijn
 * @returns {{ id: string, taskId: string, title: string, moment: string, at: number, key: string, due: string | null }[]} op volgorde
 *   van afgaan; `due` is de datum van de taak (voor `if_due` bij Voltooien)
 */
export function planReminders(sync, now, shown = []) {
  const done = shown instanceof Set ? shown : new Set(shown);
  const me = sync?.me?.id ?? null;
  const tasks = new Map((sync?.tasks ?? []).filter((t) => t && !t.is_deleted && !t.checked).map((t) => [t.id, t]));
  const zone = (sync?.settings ?? []).find((s) => s && (!me || s.owner_id === me))?.timezone || null;
  const out = [];
  for (const r of sync?.reminders ?? []) {
    if (!r || r.is_deleted || (me && r.owner_id && r.owner_id !== me)) continue;
    const task = tasks.get(r.task_id);
    if (!task) continue;
    const moment = reminderMoment(r, task);
    if (!moment) continue;
    const at = floatingToEpoch(moment, zone);
    if (at === null || at > now + HORIZON_MS || at < now - LATE_MS) continue;
    const key = `${r.id}|${moment}`;
    if (done.has(key)) continue;
    out.push({ id: r.id, taskId: task.id, title: String(task.content ?? '').slice(0, 300), moment, at, key, due: dueOf(task) });
  }
  return out.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}

/**
 * De uitgestelde herinneringen (settings.snoozes) als meldingen, zoals planReminders: alleen voor taken die nog open zijn (afgevinkt
 * of verwijderd intussen: niets meer), met de naam zoals die nu is. Een uitstel dat al lang voorbij is (een pc die uit stond) vervalt.
 */
export function planSnoozes(sync, snoozes, now) {
  const tasks = new Map((sync?.tasks ?? []).filter((t) => t && !t.is_deleted && !t.checked).map((t) => [t.id, t]));
  const me = sync?.me?.id ?? null;
  const zone = (sync?.settings ?? []).find((s) => s && (!me || s.owner_id === me))?.timezone || null;
  const out = [];
  for (const s of snoozes ?? []) {
    const task = tasks.get(s.taskId);
    if (!task || s.at < now - LATE_MS || s.at > now + HORIZON_MS) continue;
    // de datum van toen de melding verscheen (een oud uitstel zonder: die van nu)
    const due = s.due ?? dueOf(task);
    out.push({ id: s.reminderId, snoozeId: s.id, taskId: task.id, title: String(task.content ?? '').slice(0, 300), moment: epochToFloating(s.at, zone), at: s.at, key: `snooze|${s.id}`, due });
  }
  return out.sort((a, b) => a.at - b.at);
}

const dueOf = (task) => (typeof task?.due?.date === 'string' ? task.due.date : null);

/**
 * Herinneringen op notities (zoals de server en de Android-app): één tijdstip per notitie (`remind_at`, zwevend, in de tijdzone van je
 * instellingen), eenmalig of herhaald (`remind_repeat`). Alleen je eigen notities, niet in de prullenbak. Per notitie de eerstvolgende
 * keer (of een net gemiste) binnen de planning; de keer daarna komt bij een volgende verversing.
 */
export function planNoteReminders(sync, now, shown = []) {
  const done = shown instanceof Set ? shown : new Set(shown);
  const me = sync?.me?.id ?? null;
  const zone = (sync?.settings ?? []).find((s) => s && (!me || s.owner_id === me))?.timezone || null;
  const from = epochToFloating(now - LATE_MS, zone);
  const out = [];
  for (const n of sync?.notes ?? []) {
    if (!n || n.is_deleted || n.trashed_at || !n.remind_at || (me && n.owner_id && n.owner_id !== me)) continue;
    const moment = nextNoteReminder(n.remind_at, n.remind_repeat ?? null, from);
    if (!moment) continue;
    const at = floatingToEpoch(moment, zone);
    if (at === null || at > now + HORIZON_MS || at < now - LATE_MS) continue;
    const key = `note:${n.id}|${moment}`;
    if (done.has(key)) continue;
    out.push({ kind: 'note', id: n.id, noteId: n.id, title: noteHeadline(n, 300), moment, at, key });
  }
  return out.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}

/** De tijdzone uit je instellingen (waarin zwevende tijden gelden), of null: die van deze pc. */
export function accountZone(sync) {
  const me = sync?.me?.id ?? null;
  return (sync?.settings ?? []).find((s) => s && (!me || s.owner_id === me))?.timezone || null;
}

/** Zoveel keren per herinnering binnen de planning (elk uur, 26 uur vooruit: 27). */
const MAX_ALERT_TIMES = 60;

/**
 * Losse herinneringen (Herinneringen, SPEC 5r), zoals de server ze als push stuurt en de Android-app ze plant: elke keer binnen de
 * planning, en bij een vooraankondiging ook die melding (`advance` minuten vóór de keer). Alleen je eigen, niet afgerond (Klaar);
 * Volgende overslaan (`skip_until`) en Tot en met (`until`) tellen mee. Zwevende tijden, in de tijdzone van je instellingen.
 * Van wat de pc net miste (sliep, stond uit) alleen de laatste keer en de laatste vooraankondiging per herinnering, zoals de server.
 * De sleutel hoort bij de keer zelf ("alert:<id>|<keer>", "alert-advance:<id>|<keer>"): een keer gaat één keer af, en een ander
 * tijdstip (bewerkt) is een nieuwe keer.
 * @returns {{ kind: 'alert', id: string, alertId: string, advance: boolean, title: string, moment: string, occurrence: string, at: number, key: string }[]}
 */
export function planAlertReminders(sync, now, shown = []) {
  const done = shown instanceof Set ? shown : new Set(shown);
  const me = sync?.me?.id ?? null;
  const zone = (sync?.settings ?? []).find((s) => s && (!me || s.owner_id === me))?.timezone || null;
  const from = epochToFloating(now - LATE_MS, zone);
  const to = epochToFloating(now + HORIZON_MS, zone);
  const out = [];
  for (const a of sync?.alerts ?? []) {
    if (!a || typeof a.id !== 'string' || a.is_deleted || a.done_at || (me && a.owner_id && a.owner_id !== me)) continue;
    const title = alertHeadline(a, 300);
    const fires = [];
    for (const at of alertTimes(a, from, to, MAX_ALERT_TIMES)) fires.push({ advance: false, moment: at, occurrence: at });
    const adv = a.advance;
    if (Number.isInteger(adv) && adv > 0) {
      const f = clockMinutes(from);
      const t = clockMinutes(to);
      for (const at of alertTimes(a, fromClockMinutes(f + adv), fromClockMinutes(t + adv), MAX_ALERT_TIMES)) {
        fires.push({ advance: true, moment: fromClockMinutes(clockMinutes(at) - adv), occurrence: at });
      }
    }
    for (const advance of [false, true]) {
      const own = fires.filter((x) => x.advance === advance)
        .map((x) => ({ ...x, at: floatingToEpoch(x.moment, zone) }))
        .filter((x) => x.at !== null && x.at <= now + HORIZON_MS && x.at >= now - LATE_MS);
      const missed = own.filter((x) => x.at < now);
      const keep = [...missed.slice(-1), ...own.filter((x) => x.at >= now)];
      for (const x of keep) {
        const key = `${advance ? 'alert-advance' : 'alert'}:${a.id}|${x.occurrence}`;
        if (done.has(key)) continue;
        out.push({ kind: 'alert', id: a.id, alertId: a.id, advance, title, moment: x.moment, occurrence: x.occurrence, at: x.at, key });
      }
    }
  }
  return out.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
}

/**
 * Gesluimerde losse herinneringen (alleen op deze pc, zoals op Android: niets op de server): op hun tijdstip weer de pop-up, met de
 * naam zoals die nu is. Een herinnering die intussen weg is of afgerond (Klaar) komt niet meer; een sluimer die al lang voorbij is
 * (een pc die uit stond) vervalt.
 */
export function planAlertSnoozes(sync, snoozes, now) {
  const me = sync?.me?.id ?? null;
  const zone = (sync?.settings ?? []).find((s) => s && (!me || s.owner_id === me))?.timezone || null;
  const alerts = new Map((sync?.alerts ?? []).filter((a) => a && !a.is_deleted && !a.done_at && (!me || !a.owner_id || a.owner_id === me)).map((a) => [a.id, a]));
  const out = [];
  for (const s of snoozes ?? []) {
    const alert = alerts.get(s.alertId);
    if (!alert || s.at < now - LATE_MS || s.at > now + HORIZON_MS) continue;
    out.push({
      kind: 'alert', id: alert.id, alertId: alert.id, advance: s.advance === true, title: alertHeadline(alert, 300),
      moment: epochToFloating(s.at, zone), occurrence: s.occurrence, at: s.at, key: `alert-snooze|${s.id}`, snoozeId: s.id,
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Het ochtendoverzicht en de avondreview (Instellingen › Meldingen, `settings.general.morning_overview` en `evening_review`, "UU:MM"):
 * elke dag op die tijd, in de tijdzone van je instellingen. Vandaag en morgen; wat al getoond is (per dag) niet nog eens.
 */
export function planOverviews(sync, now, shown = []) {
  const done = shown instanceof Set ? shown : new Set(shown);
  const me = sync?.me?.id ?? null;
  const own = (sync?.settings ?? []).find((s) => s && (!me || s.owner_id === me)) ?? null;
  if (!own) return [];
  const zone = own.timezone || null;
  const general = generalOf(own);
  const out = [];
  for (const [overview, time] of [['morning', general.morning_overview], ['evening', general.evening_review]]) {
    if (typeof time !== 'string' || !TIME.test(time)) continue;
    const days = new Set([epochToFloating(now, zone).slice(0, 10), epochToFloating(now + 86_400_000, zone).slice(0, 10)]);
    for (const day of days) {
      const moment = `${day}T${time}`;
      const at = floatingToEpoch(moment, zone);
      if (at === null || at > now + HORIZON_MS || at < now - LATE_MS) continue;
      const key = `overview:${overview}|${day}`;
      if (done.has(key)) continue;
      out.push({ kind: 'overview', id: overview, overview, title: '', moment, at, key });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * Wat het overzicht zegt (zoals de Android-app): 's ochtends hoeveel taken er vandaag zijn (en hoeveel daarvan te laat), 's avonds
 * hoeveel er nog over zijn. Zonder namen. Null: niets te melden (de avondreview zwijgt als alles af is).
 */
export function overviewText(overview, sync, day, t) {
  const { count, items } = todayItems(sync, day, Infinity);
  const overdue = items.filter((x) => x.overdue).length;
  if (overview === 'evening') {
    if (count === 0) return null;
    return { title: t('eveningTitle'), body: t(count === 1 ? 'leftOne' : 'leftOther', { n: count }) };
  }
  if (count === 0) return { title: t('morningTitle'), body: t('morningEmpty') };
  const today = t(count === 1 ? 'todayOne' : 'todayOther', { n: count });
  return { title: t('morningTitle'), body: overdue > 0 ? t('withOverdue', { today, n: overdue }) : today };
}

/** De duur van "Uitstellen" (Instellingen › Algemeen, standaard 10 minuten), in ms. */
export function snoozeMs(sync) {
  const me = sync?.me?.id ?? null;
  const own = (sync?.settings ?? []).find((s) => s && (!me || s.owner_id === me)) ?? null;
  return generalOf(own).snooze_minutes * 60_000;
}

/**
 * Vandaag voor het systeemvak en de badge, zoals Vandaag in de web-app: open taken met een datum vóór of op vandaag ([today]
 * 'YYYY-MM-DD'), eerst wat te laat is, dan op tijdstip en prioriteit. Hooguit [max] taken voor het menu; [count] is het totaal.
 */
export function todayItems(sync, today, max = 10) {
  const items = (sync?.tasks ?? [])
    .filter((t) => t && !t.is_deleted && !t.checked && typeof t.due?.date === 'string' && t.due.date.slice(0, 10) <= today)
    .map((t) => ({ id: t.id, title: String(t.content ?? '').slice(0, 120), priority: Number.isInteger(t.priority) ? t.priority : 4, due: t.due.date, overdue: t.due.date.slice(0, 10) < today }))
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || (a.due.length > 10 ? a.due : `${a.due}T99`).localeCompare(b.due.length > 10 ? b.due : `${b.due}T99`) || a.priority - b.priority || a.id.localeCompare(b.id));
  return { count: items.length, items: items.slice(0, max) };
}
