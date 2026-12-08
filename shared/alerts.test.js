// Tests voor losse herinneringen (shared/alerts.js): de controles en het rekenen met herhalingen. De testgevallen in
// android/app/src/test/resources/alert-vectors.json gelden ook voor de Android-app (AlertRulesTest).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ALERT_ADVANCE_PRESETS, ALERT_LIMITS, ALERT_SNOOZE_CHOICES, MAX_ALERTS_PER_USER, alertAdvanceAt, alertAfter, alertAtCheck, alertDoneCheck, alertFiresBetween, alertHeadline,
  alertRepeatCheck, alertState, alertTimes, alertUntilCheck, clockMinutes, describeRepeat, durationText, fromClockMinutes, isRepeating, nextAlertAt,
} from './alerts.js';
import { buildRandomVectors, RANDOM_PATH } from '../scripts/alert-vectors.ts';
import { ENTITIES, validateValue } from './schema.js';

const VECTORS = new URL('../android/app/src/test/resources/alert-vectors.json', import.meta.url);

test('de testgevallen (ook voor Android): precies deze keren', () => {
  const { cases } = JSON.parse(readFileSync(VECTORS, 'utf8'));
  assert.ok(cases.length >= 25);
  for (const c of cases) {
    assert.deepEqual(alertTimes(c.alert, c.from, '2200-12-31T23:59', c.max), c.expect, c.name);
  }
});

// Een eenvoudige, trage berekening die alle keren dag voor dag (of stap voor stap) opsomt, zonder schattingen of sprongen.
function bruteTimes(alert, years = 4) {
  const start = clockMinutes(alert.at);
  const r = alert.repeat;
  const n = r?.interval ?? 1;
  const day0 = Math.floor(start / 1440);
  const tod = start - day0 * 1440;
  const ymd = (day) => { const d = new Date(day * 86_400_000); return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]; };
  const wd = (day) => new Date(day * 86_400_000).getUTCDay() || 7;
  const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const [sy, sm, sd] = ymd(day0);
  const out = [];
  if (!r) return [start];
  if (r.freq === 'hourly' || r.freq === 'daily' || (r.freq === 'weekly' && !r.byweekday)) {
    const step = { hourly: 60, daily: 1440, weekly: 10080 }[r.freq] * n;
    for (let t = start; t < start + years * 366 * 1440; t += step) if (!r.byweekday || r.byweekday.includes(wd(Math.floor(t / 1440)))) out.push(t);
    return out;
  }
  for (let day = day0; day < day0 + years * 366; day++) {
    const [y, m, d] = ymd(day);
    const months = (y - sy) * 12 + (m - sm);
    let hit = false;
    if (r.freq === 'weekly') {
      const weeks = Math.round(((day - (wd(day) - 1)) - (day0 - (wd(day0) - 1))) / 7);
      hit = weeks % n === 0 && r.byweekday.includes(wd(day));
    } else if (r.freq === 'yearly') {
      hit = (y - sy) % n === 0 && m === sm && d === Math.min(sd, dim(y, m));
    } else if (months % n === 0) {
      if (r.bymonthday) hit = r.bymonthday.includes(d);
      else if (r.nth === -1) hit = wd(day) === r.byweekday[0] && d + 7 > dim(y, m);
      else if (r.nth) hit = wd(day) === r.byweekday[0] && Math.ceil(d / 7) === r.nth;
      else hit = d === Math.min(sd, dim(y, m));
    }
    if (hit && day * 1440 + tod >= start) out.push(day * 1440 + tod);
  }
  return out;
}

test('willekeurige regels: gelijk aan een eenvoudige berekening stap voor stap', () => {
  let seed = 20261208;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
  let checked = 0;
  const pickSome = (from, to, max) => { const s = new Set(); const want = 1 + rnd(max); while (s.size < want) s.add(from + rnd(to - from + 1)); return [...s]; };
  for (let i = 0; i < 600; i++) {
    const at = fromClockMinutes(clockMinutes('2026-01-01T00:00') + rnd(800) * 1440 + rnd(24) * 60 + rnd(4) * 15);
    const kind = rnd(9);
    const repeat = [
      { freq: 'hourly', interval: 1 + rnd(30) },
      { freq: 'hourly', interval: 1 + rnd(30), byweekday: pickSome(1, 7, 4) },
      { freq: 'daily', interval: 1 + rnd(10) },
      { freq: 'weekly', interval: 1 + rnd(4) },
      { freq: 'weekly', interval: 1 + rnd(4), byweekday: pickSome(1, 7, 4) },
      { freq: 'monthly', interval: 1 + rnd(5) },
      { freq: 'monthly', interval: 1 + rnd(3), bymonthday: pickSome(1, 31, 5) },
      { freq: 'monthly', interval: 1 + rnd(3), nth: [1, 2, 3, 4, -1][rnd(5)], byweekday: [1 + rnd(7)] },
      { freq: 'yearly', interval: 1 + rnd(3) },
    ][kind];
    assert.equal(alertRepeatCheck(repeat), null);
    const alert = { at, repeat };
    const all = bruteTimes(alert);
    for (let j = 0; j < 5; j++) {
      const from = clockMinutes(at) - 2000 + rnd(500) * 1440 + rnd(1440);
      const want = all.find((t) => t >= from);
      if (want === undefined) continue; // voorbij wat de trage berekening opsomt
      assert.equal(nextAlertAt(alert, fromClockMinutes(from)), fromClockMinutes(want), `${JSON.stringify(alert)} vanaf ${fromClockMinutes(from)}`);
      checked += 1;
    }
  }
  assert.ok(checked > 2500, `maar ${checked} vergelijkingen`);
});

test('de willekeurige testgevallen voor Android zijn bij (scripts/alert-vectors.ts)', () => {
  const saved = readFileSync(RANDOM_PATH, 'utf8').replace(/\r\n/g, '\n');
  assert.ok(saved === buildRandomVectors(), 'alert-random.json is verouderd: draai node scripts/alert-vectors.ts');
  const { cases } = JSON.parse(saved);
  assert.equal(cases.length, 500);
  assert.ok(cases.filter((c) => c.expect.length === 6).length > 300, 'genoeg gevallen met veel keren');
  assert.ok(cases.some((c) => c.alert.until && c.expect.length > 0 && c.expect.length < 6), 'een einddatum die halverwege stopt');
});

test('de herhaling en een duur in woorden (ook voor Android): precies deze teksten', () => {
  const { descriptions, durations } = JSON.parse(readFileSync(VECTORS, 'utf8'));
  assert.ok(descriptions.length >= 20 && durations.length >= 8);
  for (const d of descriptions) {
    assert.equal(describeRepeat(d.alert, 'nl'), d.nl, JSON.stringify(d.alert));
    assert.equal(describeRepeat(d.alert, 'en'), d.en, JSON.stringify(d.alert));
  }
  for (const d of durations) assert.deepEqual([durationText(d.minutes, 'nl'), durationText(d.minutes, 'en')], [d.nl, d.en]);
  assert.deepEqual(ALERT_SNOOZE_CHOICES, [5, 10, 15, 30, 45, 60, 120, 180, 360, 1440]);
});

test('wat er in een venster afgaat: de laatste keer en de laatste vooraankondiging, niets na Klaar', () => {
  const a = { at: '2026-12-08T09:00', repeat: { freq: 'hourly' }, advance: 15 };
  assert.deepEqual(alertFiresBetween(a, '2026-12-08T09:00', '2026-12-08T11:50'), [
    { kind: 'at', moment: '2026-12-08T11:00', at: '2026-12-08T11:00' },
    { kind: 'advance', moment: '2026-12-08T11:45', at: '2026-12-08T12:00' },
  ]);
  assert.deepEqual(alertFiresBetween({ ...a, done_at: '2026-12-08T08:00:00Z' }, '2026-12-08T09:00', '2026-12-08T11:50'), []);
  assert.deepEqual(alertFiresBetween({ at: '2026-12-08T09:00' }, '2026-12-08T09:01', '2026-12-08T10:00'), []);
  assert.deepEqual(alertFiresBetween(a, '2026-12-08T10:00', '2026-12-08T09:00'), [], 'een omgekeerd venster');
});

test('tijdstip: alleen een bestaande datum met tijd in 2000-2200', () => {
  assert.equal(alertAtCheck('2026-12-08T09:30'), null);
  for (const bad of ['2026-12-08', '2026-12-08T24:00', '2026-02-29T09:00', '2026-12-08 09:30', '2026-12-08T09:30:00', 'morgen', '1999-12-31T23:59', '2201-01-01T00:00', 5, null]) {
    assert.notEqual(alertAtCheck(bad), null, String(bad));
  }
  assert.equal(alertAtCheck('2028-02-29T00:00'), null);
});

test('einddatum en klaar: datum en tijdstip', () => {
  assert.equal(alertUntilCheck('2026-12-31'), null);
  for (const bad of ['2026-12-31T09:00', '2026-13-01', '2027-02-29', '', 'gisteren']) assert.notEqual(alertUntilCheck(bad), null, bad);
  assert.equal(alertDoneCheck('2026-12-08T10:00:00.000Z'), null);
  for (const bad of ['nooit', 5, '', 'x'.repeat(41)]) assert.notEqual(alertDoneCheck(bad), null, String(bad));
});

test('herhaling: wat mag en wat niet', () => {
  for (const ok of [
    { freq: 'hourly' }, { freq: 'hourly', interval: 4, byweekday: [1, 2, 3, 4, 5] }, { freq: 'daily', interval: 999 },
    { freq: 'weekly', byweekday: [7] }, { freq: 'monthly', bymonthday: [1, 31] }, { freq: 'monthly', nth: -1, byweekday: [5] },
    { freq: 'yearly', interval: 2 },
  ]) assert.equal(alertRepeatCheck(ok), null, JSON.stringify(ok));
  const bad = [
    [null, /object/], [[], /object/], ['daily', /object/], [{}, /freq/], [{ freq: 'minutely' }, /freq/],
    [{ freq: 'daily', interval: 0 }, /interval/], [{ freq: 'daily', interval: 1000 }, /interval/], [{ freq: 'daily', interval: 1.5 }, /interval/],
    [{ freq: 'daily', byweekday: [1] }, /byweekday kan alleen/], [{ freq: 'weekly', byweekday: [] }, /byweekday/], [{ freq: 'weekly', byweekday: [1, 1] }, /byweekday/],
    [{ freq: 'weekly', byweekday: [8] }, /byweekday/], [{ freq: 'weekly', bymonthday: [1] }, /bymonthday kan alleen/], [{ freq: 'monthly', bymonthday: [0] }, /bymonthday/],
    [{ freq: 'monthly', byweekday: [1] }, /alleen met nth/], [{ freq: 'monthly', nth: 2 }, /precies één weekdag/], [{ freq: 'monthly', nth: 2, byweekday: [1, 2] }, /precies één weekdag/],
    [{ freq: 'monthly', nth: 5, byweekday: [1] }, /nth/], [{ freq: 'monthly', nth: 1, byweekday: [1], bymonthday: [3] }, /sluiten elkaar uit/],
    [{ freq: 'weekly', nth: 1 }, /nth kan alleen/], [{ freq: 'daily', tot: 3 }, /onbekend veld/],
  ];
  for (const [v, re] of bad) assert.match(alertRepeatCheck(v), re, JSON.stringify(v));
});

test('de entiteit: velden, standaardwaarden en dezelfde controles', () => {
  const e = ENTITIES.alert;
  assert.equal(e.resource, 'alerts');
  const col = (name) => e.cols.find((c) => c.name === name);
  assert.equal(col('at').required, true);
  assert.deepEqual(['title', 'description', 'repeat', 'until', 'advance', 'skip_until', 'done_at', 'labels'].map((n) => col(n).default), ['', '', null, null, null, null, null, []]);
  assert.equal(validateValue(col('at'), '2026-12-08T09:00'), null);
  assert.notEqual(validateValue(col('at'), '2026-12-08'), null);
  assert.notEqual(validateValue(col('repeat'), { freq: 'x' }), null);
  assert.equal(validateValue(col('advance'), ALERT_LIMITS.advance), null);
  assert.notEqual(validateValue(col('advance'), 0), null);
  assert.notEqual(validateValue(col('title'), 'x'.repeat(201)), null);
  assert.equal(col('owner_id').stamp, true);
  assert.ok(ALERT_ADVANCE_PRESETS.every((m) => m >= 1 && m <= ALERT_LIMITS.advance));
  assert.equal(MAX_ALERTS_PER_USER, 5000);
});

test('klokminuten heen en terug', () => {
  for (const f of ['2000-01-01T00:00', '2026-12-08T09:30', '2028-02-29T23:59', '2200-12-31T23:59']) assert.equal(fromClockMinutes(clockMinutes(f)), f);
  assert.equal(clockMinutes('2026-12-08T09:31') - clockMinutes('2026-12-08T09:30'), 1);
  assert.equal(clockMinutes('kapot'), null);
});

test('de volgende keer, de keer erna en de vooraankondiging', () => {
  const weekly = { at: '2026-12-01T10:00', repeat: { freq: 'weekly' } };
  assert.equal(nextAlertAt(weekly, '2026-12-08T10:01'), '2026-12-15T10:00');
  assert.equal(alertAfter(weekly, '2026-12-08T10:00'), '2026-12-15T10:00');
  assert.equal(alertAfter({ at: '2026-12-08T10:00' }, '2026-12-08T10:00'), null);
  assert.equal(alertAdvanceAt('2026-12-08T10:00', 30), '2026-12-08T09:30');
  assert.equal(alertAdvanceAt('2026-12-08T00:10', 60 * 24), '2026-12-07T00:10');
  assert.equal(alertAdvanceAt('2026-12-08T10:00', 0), null);
  assert.equal(alertAdvanceAt('kapot', 30), null);
  assert.deepEqual(alertTimes(weekly, '2026-12-08T00:00', '2026-12-20T00:00'), ['2026-12-08T10:00', '2026-12-15T10:00']);
  assert.deepEqual(alertTimes(weekly, '2026-12-08T00:00', 'kapot'), []);
});

test('toestand: actief, afgelopen of klaar', () => {
  const now = '2026-12-08T12:00';
  assert.deepEqual(alertState({ at: '2026-12-09T09:00' }, now), { state: 'active', next: '2026-12-09T09:00' });
  assert.deepEqual(alertState({ at: '2026-12-08T09:00' }, now), { state: 'ended', next: null });
  assert.deepEqual(alertState({ at: '2026-12-01T09:00', repeat: { freq: 'daily' }, until: '2026-12-07' }, now), { state: 'ended', next: null });
  assert.deepEqual(alertState({ at: '2026-12-01T09:00', repeat: { freq: 'daily' } }, now), { state: 'active', next: '2026-12-09T09:00' });
  assert.deepEqual(alertState({ at: '2026-12-09T09:00', done_at: '2026-12-08T11:00:00.000Z' }, now), { state: 'done', next: null });
  assert.equal(isRepeating({ repeat: { freq: 'daily' } }), true);
  assert.equal(isRepeating({ repeat: null }), false);
});

test('de kop van een melding: titel, anders de eerste regel van de beschrijving', () => {
  assert.equal(alertHeadline({ title: '  Bel de tandarts ', description: 'x' }), 'Bel de tandarts');
  assert.equal(alertHeadline({ title: '', description: '\n  Pillen innemen\nmet water' }), 'Pillen innemen');
  assert.equal(alertHeadline({ title: '', description: '' }), '');
  assert.equal(alertHeadline({ title: 'x'.repeat(300) }, 50).length, 50);
});
