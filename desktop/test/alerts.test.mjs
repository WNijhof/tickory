// Losse herinneringen (Herinneringen, SPEC 5r) in de desktop-app: ophalen (ook bij een oudere server), plannen zoals de server en de
// Android-app (vooraankondiging, overslaan, tot en met, afgerond, net gemist), sluimeren op deze pc, wat de pop-up toont, en de melding
// van Windows als de pop-up uit staat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OLD_SERVER_RESOURCES, RESOURCES, mergeSync } from '../lib/syncCache.mjs';
import { LATE_MS, accountZone, planAlertReminders, planAlertSnoozes } from '../lib/reminderPlan.mjs';
import { dayText, popupView, skipTarget, skipUntilFor, snoozeChoices, whenText } from '../lib/alertPopup.mjs';
import { addAlertSnooze, removeAlertSnooze, settingsOf } from '../lib/settings.mjs';
import { alertToastXml, openUrl, parseActionUrl } from '../lib/toast.mjs';
import { KEYS, template, translator } from '../lib/i18n.mjs';

const ME = 'user-anna-0001';
const nl = translator('nl');
const en = translator('en');
// dinsdag 8 december 2026, 09:00 in Amsterdam (UTC+1)
const NOW = Date.UTC(2026, 11, 8, 8, 0);
const local = (h, m, day = 8) => Date.UTC(2026, 11, day, h - 1, m);

const sync = (alerts, extra = {}) => ({
  sync_token: 'a-1', me: { id: ME },
  settings: [{ id: 'settings-anna', owner_id: ME, timezone: 'Europe/Amsterdam' }],
  alerts: alerts.map((a) => ({ owner_id: ME, title: '', description: '', repeat: null, until: null, advance: null, skip_until: null, done_at: null, labels: [], ...a })),
  labels: [{ id: 'label-gezond01', name: 'Gezondheid' }],
  ...extra,
});

test('ophalen: herinneringen en labels erbij; een server van vóór 0.14 krijgt het verzoek zonder "alerts"', () => {
  assert.ok(RESOURCES.includes('alerts') && RESOURCES.includes('labels'));
  assert.deepEqual(OLD_SERVER_RESOURCES, RESOURCES.filter((r) => r !== 'alerts'));
  const a = mergeSync(null, { sync_token: 's1', full_sync: true, me: { id: ME }, alerts: [{ id: 'alert-0001', title: 'A' }, { id: 'alert-0002', title: 'B' }] });
  assert.deepEqual(a.alerts.map((x) => x.id), ['alert-0001', 'alert-0002']);
  const b = mergeSync(a, { sync_token: 's2', full_sync: false, alerts: [{ id: 'alert-0001', is_deleted: true }, { id: 'alert-0003', title: 'C' }] });
  assert.deepEqual(b.alerts.map((x) => x.id).sort(), ['alert-0002', 'alert-0003']);
  // het antwoord van een oude server (zonder alerts): een delta laat de herinneringen staan
  const c = mergeSync(b, { sync_token: 's3', full_sync: false, tasks: [] });
  assert.equal(c.alerts.length, 2);
  assert.equal(accountZone(sync([])), 'Europe/Amsterdam');
  assert.equal(accountZone(null), null);
});

test('plannen: eenmalig, elke dag (ook net gemist), elke 2 uur met vooraankondiging; niet afgerond, van een ander, verwijderd of voorbij', () => {
  const data = sync([
    { id: 'alert-eenmalig', title: 'Tandarts', at: '2026-12-08T09:30' },
    { id: 'alert-dagelijks', title: 'Pil', at: '2026-12-01T08:55', repeat: { freq: 'daily' } },
    { id: 'alert-elk2uur', title: 'Water', at: '2026-12-08T07:00', repeat: { freq: 'hourly', interval: 2 }, advance: 10 },
    { id: 'alert-afgerond', title: 'Klaar', at: '2026-12-08T10:00', repeat: { freq: 'daily' }, done_at: '2026-12-07T10:00:00.000Z' },
    { id: 'alert-vanbob01', title: 'Van Bob', at: '2026-12-08T10:00', owner_id: 'user-bob-00001' },
    { id: 'alert-weg00001', title: 'Weg', at: '2026-12-08T10:00', is_deleted: true },
    { id: 'alert-overslaan', title: 'Overslaan', at: '2026-12-01T10:00', repeat: { freq: 'daily' }, skip_until: '2026-12-08T10:01' },
    { id: 'alert-afgelopen', title: 'Afgelopen', at: '2026-12-01T10:00', repeat: { freq: 'daily' }, until: '2026-12-07' },
    { id: 'alert-langgeled', title: 'Lang geleden', at: '2026-12-08T08:30' },
  ]);
  const plan = planAlertReminders(data, NOW);
  const keys = plan.map((r) => r.key);
  // eenmalig om 09:30 Amsterdamse tijd
  const once = plan.find((r) => r.alertId === 'alert-eenmalig');
  assert.deepEqual({ ...once }, { kind: 'alert', id: 'alert-eenmalig', alertId: 'alert-eenmalig', advance: false, title: 'Tandarts', moment: '2026-12-08T09:30', occurrence: '2026-12-08T09:30', at: local(9, 30), key: 'alert:alert-eenmalig|2026-12-08T09:30' });
  // elke dag: vijf minuten geleden gemist (de pc sliep) en morgen
  assert.deepEqual(plan.filter((r) => r.alertId === 'alert-dagelijks').map((r) => r.moment), ['2026-12-08T08:55', '2026-12-09T08:55']);
  // elke 2 uur vanaf 07:00: 09:00 (nu) tot en met morgen 11:00, en de vooraankondiging 10 minuten eerder (08:50 net gemist)
  const water = plan.filter((r) => r.alertId === 'alert-elk2uur');
  assert.equal(water.filter((r) => !r.advance).length, 14);
  assert.equal(water.filter((r) => r.advance).length, 14);
  assert.deepEqual(water.find((r) => r.advance), { kind: 'alert', id: 'alert-elk2uur', alertId: 'alert-elk2uur', advance: true, title: 'Water', moment: '2026-12-08T08:50', occurrence: '2026-12-08T09:00', at: local(8, 50), key: 'alert-advance:alert-elk2uur|2026-12-08T09:00' });
  assert.ok(keys.includes('alert:alert-elk2uur|2026-12-09T11:00') && !keys.includes('alert:alert-elk2uur|2026-12-09T13:00'), 'tot 26 uur vooruit');
  // overslaan: vandaag 10:00 niet, morgen wel
  assert.deepEqual(plan.filter((r) => r.alertId === 'alert-overslaan').map((r) => r.moment), ['2026-12-09T10:00']);
  for (const id of ['alert-afgerond', 'alert-vanbob01', 'alert-weg00001', 'alert-afgelopen', 'alert-langgeled']) {
    assert.ok(!plan.some((r) => r.alertId === id), id);
  }
  // op volgorde van afgaan
  assert.deepEqual(plan.map((r) => r.at), [...plan.map((r) => r.at)].sort((a, b) => a - b));
  // wat al getoond is, niet nog eens
  const again = planAlertReminders(data, NOW, ['alert:alert-eenmalig|2026-12-08T09:30', 'alert-advance:alert-elk2uur|2026-12-08T09:00']);
  assert.ok(!again.some((r) => r.key === 'alert:alert-eenmalig|2026-12-08T09:30'));
  assert.ok(!again.some((r) => r.key === 'alert-advance:alert-elk2uur|2026-12-08T09:00'));
  assert.equal(again.length, plan.length - 2);
  // zonder gegevens: niets
  assert.deepEqual(planAlertReminders(null, NOW), []);
});

test('plannen: van wat gemist is alleen de laatste keer, en precies op de grens van "net gemist" nog wel', () => {
  // elk uur, maar de pc stond net een kwartier uit: alleen de laatste keer (en geen stapel)
  const data = sync([{ id: 'alert-elkuur01', title: 'Elk uur', at: '2026-12-08T08:00', repeat: { freq: 'hourly' }, advance: 5 }]);
  const plan = planAlertReminders(data, local(9, 4));
  const missed = plan.filter((r) => r.at < local(9, 4));
  assert.deepEqual(missed.map((r) => r.key), ['alert-advance:alert-elkuur01|2026-12-08T09:00', 'alert:alert-elkuur01|2026-12-08T09:00']);
  const edge = planAlertReminders(sync([{ id: 'alert-grens001', at: '2026-12-08T08:45' }]), NOW);
  assert.equal(edge.length, 1, `${LATE_MS / 60000} minuten geleden telt nog`);
  assert.equal(edge[0].title, '', 'zonder titel: de pop-up neemt de beschrijving of "Herinnering"');
});

test('sluimeren: alleen op deze pc, één per melding, en niet meer als de herinnering weg of afgerond is', () => {
  let s = settingsOf(null);
  assert.equal(s.alertPopup, true, 'standaard als pop-up');
  assert.deepEqual(s.alertSnoozes, []);
  assert.equal(settingsOf({ alertPopup: false }).alertPopup, false);
  assert.equal(settingsOf({ alertPopup: 'ja' }).alertPopup, true);
  s = addAlertSnooze(s, { id: 'snooze1', alertId: 'alert-eenmalig', advance: false, occurrence: '2026-12-08T09:30', at: local(9, 40) });
  s = addAlertSnooze(s, { id: 'snooze2', alertId: 'alert-eenmalig', advance: false, occurrence: '2026-12-08T09:30', at: local(9, 45) });
  s = addAlertSnooze(s, { id: 'snooze3', alertId: 'alert-elk2uur', advance: true, occurrence: '2026-12-08T09:00', at: local(9, 5) });
  assert.deepEqual(s.alertSnoozes.map((x) => x.id), ['snooze2', 'snooze3'], 'een nieuwe sluimer van dezelfde melding vervangt de oude');
  assert.equal(addAlertSnooze(s, { id: 'kapot!', alertId: 'x', occurrence: 'nu', at: 1 }), s, 'iets kapots wordt niet bewaard');
  // bewaard en weer ingelezen: hetzelfde; kapotte rijen vallen weg
  assert.deepEqual(settingsOf(JSON.parse(JSON.stringify({ ...s, alertSnoozes: [...s.alertSnoozes, { id: 'x' }, null] }))).alertSnoozes, s.alertSnoozes);
  const data = sync([
    { id: 'alert-eenmalig', title: 'Tandarts', at: '2026-12-08T09:30' },
    { id: 'alert-elk2uur', title: 'Water', at: '2026-12-08T07:00', repeat: { freq: 'hourly', interval: 2 }, done_at: '2026-12-08T08:59:00.000Z' },
  ]);
  const plan = planAlertSnoozes(data, s.alertSnoozes, NOW);
  assert.deepEqual(plan, [{ kind: 'alert', id: 'alert-eenmalig', alertId: 'alert-eenmalig', advance: false, title: 'Tandarts', moment: '2026-12-08T09:45', occurrence: '2026-12-08T09:30', at: local(9, 45), key: 'alert-snooze|snooze2', snoozeId: 'snooze2' }]);
  assert.deepEqual(planAlertSnoozes(sync([]), s.alertSnoozes, NOW), [], 'herinnering verwijderd: niets');
  assert.deepEqual(planAlertSnoozes(data, s.alertSnoozes, local(11, 0)), [], 'al lang voorbij (de pc stond uit): vervalt');
  assert.deepEqual(removeAlertSnooze(s, 'snooze2').alertSnoozes.map((x) => x.id), ['snooze3']);
});

test('de pop-up: dag en tijd in woorden, Nederlands en Engels', () => {
  assert.equal(dayText('2026-12-08', '2026-12-08'), 'vandaag');
  assert.equal(dayText('2026-12-09', '2026-12-08'), 'morgen');
  assert.equal(dayText('2026-12-07', '2026-12-08'), 'gisteren');
  assert.equal(dayText('2026-12-10', '2026-12-08'), 'do 10 dec');
  assert.equal(dayText('2027-01-05', '2026-12-08'), 'di 5 jan 2027');
  assert.equal(dayText('2026-12-10', '2026-12-08', 'en'), 'Thu Dec 10');
  assert.equal(dayText('2026-12-09', '2026-12-08', 'en'), 'tomorrow');
  assert.equal(whenText('2026-12-08T09:30', '2026-12-08'), 'vandaag 09:30');
  assert.equal(whenText('2027-01-05T07:00', '2026-12-08', 'en'), 'Tue Jan 5 2027 07:00');
  assert.equal(whenText(null, '2026-12-08'), '');
  assert.equal(skipUntilFor('2026-12-08T23:59'), '2026-12-09T00:00');
  assert.deepEqual(snoozeChoices(10), { standard: 10, others: [5, 15, 30, 45, 60, 120, 180, 360, 1440] });
  assert.equal(snoozeChoices(0).standard, 10);
  assert.equal(snoozeChoices(25).others.length, 10, 'een eigen standaard: alle vaste keuzes erbij');
});

test('de pop-up: kop, wanneer, beschrijving, herhaling met de volgende keer, labels, en wat Meer kan', () => {
  const data = sync([
    { id: 'alert-elk2uur', title: 'Water', description: 'Water', at: '2026-12-08T07:00', repeat: { freq: 'hourly', interval: 2 }, advance: 10, labels: ['label-gezond01', 'label-weg00001'] },
    { id: 'alert-eenmalig', title: 'Tandarts', description: 'Afspraak verzetten\nbellen voor 12:00', at: '2026-12-08T09:30' },
    { id: 'alert-totenmet', title: 'Pil', at: '2026-12-01T09:00', repeat: { freq: 'daily' }, until: '2026-12-20' },
    { id: 'alert-laatste1', title: '', description: 'Laatste keer\nmeer', at: '2026-12-01T09:00', repeat: { freq: 'daily' }, until: '2026-12-08' },
  ]);
  const advance = popupView({ key: 'alert-advance:alert-elk2uur|2026-12-08T09:00', alertId: 'alert-elk2uur', advance: true, title: 'Water', occurrence: '2026-12-08T09:00' }, data, '2026-12-08T08:50', 'nl', nl);
  assert.deepEqual(advance, {
    key: 'alert-advance:alert-elk2uur|2026-12-08T09:00', alertId: 'alert-elk2uur', header: 'Vooraankondiging · over 10 minuten', title: 'Water',
    when: 'Gepland voor vandaag 09:00', description: null, repeat: 'Herhaling: Elke 2 uur', next: 'Volgende keer: vandaag 11:00',
    labels: 'Labels: Gezondheid', exists: true, canSkip: true, skipWhen: 'vandaag 09:00', canComplete: true,
  });
  // de keer zelf: overslaan slaat de keer daarna over
  const at = popupView({ key: 'alert:alert-elk2uur|2026-12-08T09:00', alertId: 'alert-elk2uur', advance: false, title: 'Water', occurrence: '2026-12-08T09:00' }, data, '2026-12-08T09:00', 'nl', nl);
  assert.equal(at.header, 'Herinnering');
  assert.equal(at.skipWhen, 'vandaag 11:00');
  assert.equal(skipTarget(data.alerts[0], { advance: false, occurrence: '2026-12-08T09:00' }), '2026-12-08T11:00');
  assert.equal(skipTarget(data.alerts[0], { advance: true, occurrence: '2026-12-08T09:00' }), '2026-12-08T09:00');
  const once = popupView({ key: 'alert:alert-eenmalig|2026-12-08T09:30', alertId: 'alert-eenmalig', advance: false, title: 'Tandarts', occurrence: '2026-12-08T09:30' }, data, '2026-12-08T09:30', 'nl', nl);
  assert.equal(once.description, 'Afspraak verzetten\nbellen voor 12:00');
  assert.equal(once.repeat, null);
  assert.equal(once.next, null);
  assert.equal(once.labels, null);
  assert.equal(once.canSkip, false);
  assert.equal(once.canComplete, false);
  const until = popupView({ key: 'k', alertId: 'alert-totenmet', advance: false, title: 'Pil', occurrence: '2026-12-08T09:00' }, data, '2026-12-08T09:00', 'nl', nl);
  assert.equal(until.repeat, 'Herhaling: Elke dag, tot en met zo 20 dec');
  const last = popupView({ key: 'k', alertId: 'alert-laatste1', advance: false, title: '', occurrence: '2026-12-08T09:00' }, data, '2026-12-08T09:00', 'en', en);
  assert.equal(last.title, 'Laatste keer', 'zonder titel: de eerste regel van de beschrijving');
  assert.equal(last.next, 'This was the last time');
  assert.equal(last.canSkip, false);
  assert.equal(last.when, 'Scheduled for today 09:00');
  // intussen verwijderd: de pop-up houdt de naam, zonder Meer
  const gone = popupView({ key: 'k', alertId: 'alert-bestaatniet', advance: false, title: 'Oud', occurrence: '2026-12-08T09:00' }, data, '2026-12-08T09:00', 'nl', nl);
  assert.equal(gone.title, 'Oud');
  assert.equal(gone.exists, false);
  assert.equal(gone.canSkip, false);
  // de test-pop-up (Instellingen › Meldingen): eigen titel en uitleg
  const tryIt = popupView({ key: 'test|1', alertId: 'test', advance: false, title: nl('alertTestTitle'), description: nl('alertTestBody'), occurrence: '2026-12-08T09:00' }, data, '2026-12-08T09:00', 'nl', nl);
  assert.equal(tryIt.description, nl('alertTestBody'));
  // de teksten van de pop-up bestaan in beide talen
  for (const k of KEYS.filter((x) => x.startsWith('alert'))) assert.notEqual(en(k), k, k);
});

test('als melding van Windows (pop-up uit): blijft staan, Openen opent de herinnering; het adres terug alleen met een geldig id', () => {
  const xml = alertToastXml({ title: 'Bellen & mailen', lines: ['Herinnering', 'Gepland voor vandaag 09:30', 'te veel'], alertId: 'alert-eenmalig', t: nl });
  assert.match(xml, /scenario="reminder"/);
  assert.match(xml, /<text>Bellen &amp; mailen<\/text><text>Herinnering<\/text><text>Gepland voor vandaag 09:30<\/text><\/binding>/);
  assert.match(xml, /launch="tickory:\/\/open\?alert=alert-eenmalig"/);
  assert.match(xml, /<action content="Openen" activationType="protocol" arguments="tickory:\/\/open\?alert=alert-eenmalig"\/>/);
  assert.equal(openUrl({ alert: 'alert-eenmalig' }), 'tickory://open?alert=alert-eenmalig');
  assert.deepEqual(parseActionUrl('tickory://open?alert=alert-eenmalig'), { action: 'open', alertId: 'alert-eenmalig' });
  assert.equal(parseActionUrl('tickory://open?alert=kort'), null);
  assert.equal(parseActionUrl('tickory://open?alert=<script>'), null);
});

test('de pop-up krijgt de sjablonen met de plekken er nog in (de teller "1 van 2", de standaardduur)', () => {
  const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
  assert.equal(fill(template('nl', 'alertCounter'), { i: 1, n: 2 }), '1 van 2');
  assert.equal(fill(template('en', 'alertCounter'), { i: 1, n: 3 }), '1 of 3');
  assert.equal(fill(template('nl', 'alertSnoozeDefault'), { duration: '10 minuten' }), '10 minuten (standaard)');
  assert.equal(fill(template('en', 'alertSnoozeDefault'), { duration: '10 minutes' }), '10 minutes (default)');
  // een onbekende taal valt terug op Engels; een onbekende sleutel is de sleutel zelf
  assert.equal(template('fr', 'alertDismiss'), translator('en')('alertDismiss'));
  assert.equal(template('nl', 'bestaatNiet'), 'bestaatNiet');
  for (const k of KEYS.filter((x) => x.startsWith('alert'))) assert.ok(template('nl', k).length > 0, k);
});
