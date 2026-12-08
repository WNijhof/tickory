// Tests voor het onderdeel Herinneringen in de web-app (core/alerts.js): de lijst, de groepen, overslaan en de snelle tijden.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alertCounts, alertGroups, alertIdFromHash, alertLabels, alertList, defaultStart, quickStarts, scopeOfAlertRoute, skipNext, whenText } from './alerts.js';
import { setLanguage } from './i18n.js';
import { setClockFormat } from './format.js';

const NOW = '2026-12-08T09:30'; // dinsdag

function viewOf(alerts, labels = []) {
  return {
    alerts: new Map(alerts.map((a) => [a.id, { title: '', description: '', repeat: null, until: null, advance: null, skip_until: null, done_at: null, labels: [], owner_id: 'u1', ...a }])),
    labels: new Map(labels.map((l) => [l.id, l])),
  };
}

const view = viewOf([
  { id: 'a-hourly', title: 'Water drinken', at: '2026-12-01T08:00', repeat: { freq: 'hourly' }, labels: ['l-health'] },
  { id: 'a-dentist', title: 'Tandarts', description: 'Neem de pas mee', at: '2026-12-09T14:30' },
  { id: 'a-rent', title: 'Huur', at: '2026-12-01T09:00', repeat: { freq: 'monthly' } },
  { id: 'a-week', title: 'Vuilnis', at: '2026-12-11T19:00' },
  { id: 'a-past', title: 'Pakket', at: '2026-12-07T10:00' },
  { id: 'a-done', title: 'Cursus', at: '2026-11-01T10:00', repeat: { freq: 'weekly' }, done_at: '2026-12-05T12:00:00.000Z' },
  { id: 'a-ended', title: 'Kuur', at: '2026-11-01T08:00', repeat: { freq: 'daily' }, until: '2026-11-10' },
  { id: 'a-other', title: 'Niet van mij', at: '2026-12-08T12:00', owner_id: 'u2' },
], [{ id: 'l-health', name: 'Gezondheid' }]);

test('de lijst: actief op volgorde van de volgende keer, alleen eigen herinneringen', () => {
  const list = alertList(view, { now: NOW, userId: 'u1' });
  assert.deepEqual(list.map((x) => [x.alert.id, x.next]), [
    ['a-hourly', '2026-12-08T10:00'],
    ['a-dentist', '2026-12-09T14:30'],
    ['a-week', '2026-12-11T19:00'],
    ['a-rent', '2027-01-01T09:00'],
  ]);
  assert.ok(list.every((x) => x.state === 'active'));
});

test('de lijst: klaar en afgelopen, het laatst afgeronde bovenaan', () => {
  const list = alertList(view, { scope: 'done', now: NOW, userId: 'u1' });
  assert.deepEqual(list.map((x) => [x.alert.id, x.state]), [['a-past', 'ended'], ['a-done', 'done'], ['a-ended', 'ended']]);
});

test('zoeken (ook in beschrijving en labels, zonder accenten) en filteren op label', () => {
  assert.deepEqual(alertList(view, { query: 'PAS', now: NOW, userId: 'u1' }).map((x) => x.alert.id), ['a-dentist']);
  assert.deepEqual(alertList(view, { query: 'gezondheid', now: NOW, userId: 'u1' }).map((x) => x.alert.id), ['a-hourly']);
  assert.deepEqual(alertList(viewOf([{ id: 'a1', title: 'Café', at: '2026-12-09T09:00' }]), { query: 'cafe', now: NOW }).map((x) => x.alert.id), ['a1']);
  assert.deepEqual(alertList(view, { labelId: 'l-health', now: NOW, userId: 'u1' }).map((x) => x.alert.id), ['a-hourly']);
});

test('groepen: vandaag, morgen, de komende 7 dagen en later', () => {
  const groups = alertGroups(alertList(view, { now: NOW, userId: 'u1' }), NOW);
  assert.deepEqual(groups.map((g) => [g.key, g.items.map((x) => x.alert.id)]), [
    ['today', ['a-hourly']], ['tomorrow', ['a-dentist']], ['week', ['a-week']], ['later', ['a-rent']],
  ]);
});

test('tellen en de labels op actieve herinneringen', () => {
  assert.deepEqual(alertCounts(view, NOW, 'u1'), { active: 4, done: 3 });
  assert.deepEqual(alertLabels(view, NOW, 'u1').map((x) => [x.label.name, x.count]), [['Gezondheid', 1]]);
});

test('volgende overslaan: de eerstvolgende keer vervalt, alleen bij een herhaling', () => {
  const hourly = view.alerts.get('a-hourly');
  assert.deepEqual(skipNext(hourly, NOW), { skipped: '2026-12-08T10:00', skip_until: '2026-12-08T10:01', next: '2026-12-08T11:00' });
  assert.equal(skipNext(view.alerts.get('a-dentist'), NOW), null, 'eenmalig: verwijderen of klaar, niet overslaan');
  assert.equal(skipNext(view.alerts.get('a-done'), NOW), null);
  assert.equal(skipNext({ ...hourly, until: '2026-12-08', at: '2026-12-08T09:00', repeat: { freq: 'daily' } }, NOW), null, 'geen volgende keer meer');
  const lastOne = skipNext({ ...hourly, at: '2026-12-01T22:00', repeat: { freq: 'daily' }, until: '2026-12-08' }, NOW);
  assert.deepEqual(lastOne, { skipped: '2026-12-08T22:00', skip_until: '2026-12-08T22:01', next: null });
});

test('snelle tijden en het standaardtijdstip', () => {
  assert.deepEqual(quickStarts(NOW), [
    { key: 'in10', at: '2026-12-08T09:40' },
    { key: 'in60', at: '2026-12-08T10:30' },
    { key: 'tonight', at: '2026-12-08T20:00' },
    { key: 'tomorrow', at: '2026-12-09T09:00' },
    { key: 'monday', at: '2026-12-14T09:00' },
  ]);
  assert.deepEqual(quickStarts('2026-12-08T19:45').map((q) => q.key), ['in10', 'in60', 'tomorrow', 'monday'], 'vanavond is te dichtbij');
  assert.equal(quickStarts('2026-12-14T08:00').at(-1).at, '2026-12-21T09:00', 'op maandag: de maandag erna');
  assert.equal(quickStarts('2026-12-31T23:57')[0].at, '2027-01-01T00:10');
  assert.equal(defaultStart('2026-12-08T09:30'), '2026-12-08T10:00');
  assert.equal(defaultStart('2026-12-08T09:50'), '2026-12-08T11:00');
  assert.equal(defaultStart('2026-12-08T10:00'), '2026-12-08T11:00', 'precies op het uur: het uur erna');
  assert.equal(defaultStart('2026-12-08T23:50'), '2026-12-09T01:00');
});

test('tekst van een tijdstip, adres en route', () => {
  setLanguage('nl');
  setClockFormat('24h');
  assert.equal(whenText('2026-12-08T09:00', '2026-12-08'), 'vandaag 09:00');
  assert.equal(whenText('2026-12-09T14:30', '2026-12-08'), 'morgen 14:30');
  assert.equal(whenText(null, '2026-12-08'), '');
  assert.equal(alertIdFromHash('#alert=abcDEF12_-'), 'abcDEF12_-');
  assert.equal(alertIdFromHash('#alert=kort'), null);
  assert.equal(alertIdFromHash('#note=abcdefgh'), null);
  assert.deepEqual(scopeOfAlertRoute({ type: 'alerts' }), { scope: 'active', labelId: null });
  assert.deepEqual(scopeOfAlertRoute({ type: 'alerts', id: 'done' }), { scope: 'done', labelId: null });
  assert.deepEqual(scopeOfAlertRoute({ type: 'alerts', id: 'label:l-1' }), { scope: 'active', labelId: 'l-1' });
});

// ---------- tegen de echte server: de acties, het opruimen van labels en het seintje aan Android ----------

import { handleSync } from '../../server/sync.ts';
import { addUser, freshDb } from '../../server/testutil.ts';
import { MemoryAdapter, Store } from './store.js';
import { SyncClient } from './syncClient.js';
import { createActions } from './actions.js';
import { reminderFingerprint } from './android.js';

async function client() {
  const db = freshDb();
  const user = addUser(db, 'anna', 'Anna');
  const store = new Store(new MemoryAdapter(), { onPersistError: () => {} });
  const errors = [];
  const transport = async (body) => JSON.parse(JSON.stringify(handleSync(db, JSON.parse(JSON.stringify(body)), user.id)));
  const sync = new SyncClient({ store, transport, onCommandErrors: (e) => errors.push(...e) });
  let counter = 0;
  const actions = createActions(store, { makeId: () => `alert${String(++counter).padStart(10, '0')}` });
  await store.init();
  await sync.syncNow();
  const strip = () => JSON.stringify([...store.view.alerts.values()].map(({ created_at, updated_at, ...a }) => a).sort((a, b) => (a.id < b.id ? -1 : 1)));
  /** Voert iets uit en controleert dat wat direct te zien was ook is wat de server bevestigt, zonder geweigerde commando's. */
  const settle = async (fn) => {
    const result = await fn();
    const before = strip();
    assert.equal(await sync.syncNow(), true);
    assert.deepEqual(errors, [], 'de server weigerde iets');
    assert.equal(strip(), before, 'de server bevestigt wat direct te zien was');
    return result;
  };
  return { db, user, store, sync, actions, errors, settle };
}

test('herinneringen via de server: maken, bewerken, overslaan, afronden en weer aanzetten, verwijderen', async () => {
  const c = await client();
  const labelId = await c.settle(() => c.actions.addLabel('Gezondheid'));
  assert.ok(c.store.view.labels.has(labelId));
  const id = await c.settle(() => c.actions.addAlert({
    title: 'Pillen', description: 'Met water', at: '2026-12-08T08:00', repeat: { freq: 'daily' }, until: '2026-12-31', advance: 15, labels: [labelId],
  }));
  const a = c.store.view.alerts.get(id);
  assert.equal(a.title, 'Pillen');
  assert.deepEqual(a.repeat, { freq: 'daily' });
  assert.equal(a.until, '2026-12-31');
  assert.equal(a.advance, 15);
  assert.equal(a.owner_id, c.user.id);
  assert.deepEqual(a.labels, [labelId]);
  assert.deepEqual(alertList(c.store.view, { now: NOW, userId: c.user.id }).map((x) => x.next), ['2026-12-09T08:00']);

  await c.settle(() => c.actions.updateAlert(id, { at: '2026-12-08T10:00', title: 'Pillen innemen' }));
  assert.equal(c.store.view.alerts.get(id).at, '2026-12-08T10:00');

  const s = skipNext(c.store.view.alerts.get(id), NOW);
  assert.equal(s.skipped, '2026-12-08T10:00');
  await c.settle(() => c.actions.skipAlertUntil(id, s.skip_until));
  assert.equal(alertList(c.store.view, { now: NOW }).find((x) => x.alert.id === id).next, '2026-12-09T10:00', 'vandaag overgeslagen');

  await c.settle(() => c.actions.completeAlert(id, new Date('2026-12-08T09:31:00Z')));
  assert.equal(alertList(c.store.view, { scope: 'done', now: NOW }).find((x) => x.alert.id === id).state, 'done');
  await c.settle(() => c.actions.reopenAlert(id));
  assert.equal(c.store.view.alerts.get(id).done_at, null);

  const once = await c.settle(() => c.actions.addAlert({ title: 'Bellen', at: '2026-12-10T11:00' }));
  assert.equal(c.store.view.alerts.get(once).repeat, null);
  assert.equal(c.store.view.alerts.get(once).until, null, 'een einddatum hoort alleen bij een herhaling');
  await c.settle(() => c.actions.deleteAlerts([id, once]));
  assert.equal(c.store.view.alerts.size, 0);
});

test('een label weg: ook uit de herinneringen (zoals op de server); en Android hoort van elke wijziging', async () => {
  const c = await client();
  const labelId = await c.settle(() => c.actions.addLabel('Gezond'));
  const id = await c.settle(() => c.actions.addAlert({ title: 'Sporten', at: '2026-12-09T19:00', labels: [labelId] }));
  const before = reminderFingerprint(c.store.view, c.user.id);
  await c.settle(() => c.actions.updateAlert(id, { title: 'Hardlopen' }));
  const renamed = reminderFingerprint(c.store.view, c.user.id);
  assert.notEqual(renamed, before, 'de titel staat in de pop-up');
  await c.settle(() => c.actions.deleteLabel(labelId));
  assert.deepEqual(c.store.view.alerts.get(id).labels, []);
  assert.notEqual(reminderFingerprint(c.store.view, c.user.id), renamed);
});
