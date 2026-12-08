// De brug naar de desktop-app (core/desktop.js): veilig zonder app, het aantal voor de badge, en het losse venster Taak toevoegen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { desktopBridge, isDesktopQuickAdd, todayCount, watchBadge } from './desktop.js';
import { voiceSupport } from './voice.js';

test('de brug: zonder desktop-app doet hij niets, en een fout in de app breekt de web-app niet', () => {
  assert.equal(desktopBridge(undefined).available, false);
  assert.equal(desktopBridge(undefined).setSession('x'), undefined);
  assert.equal(desktopBridge({ setBadge() { throw new Error('stuk'); } }).setBadge(3), undefined);
  const calls = [];
  const host = { setSession(t) { calls.push(['setSession', t, this === host]); }, takeQuickAddRequest: () => true };
  const b = desktopBridge(host);
  b.setSession(null);
  assert.deepEqual(calls, [['setSession', '', true]], 'aangeroepen op het object van de app zelf, null wordt leeg');
  assert.equal(b.takeQuickAddRequest(), true);
  assert.equal(desktopBridge({ takeQuickAddRequest: () => 'ja' }).takeQuickAddRequest(), false, 'alleen echt true');
});

test('het thema: alleen thema en accent gaan naar de app, en een keuze in de app komt terug', () => {
  const sent = [];
  let listener = null;
  const b = desktopBridge({ setAppearance: (a, initial) => sent.push([a, initial]), onAppearance: (fn) => { listener = fn; } });
  b.setAppearance({ theme: 'dark', accent: 'teal', extra: 'x' }, true);
  b.setAppearance({ theme: 'light', accent: 'tomato' });
  assert.deepEqual(sent, [[{ theme: 'dark', accent: 'teal' }, true], [{ theme: 'light', accent: 'tomato' }, false]]);
  const got = [];
  b.onAppearance((a) => got.push(a));
  listener({ theme: 'dark', accent: 'rose' });
  assert.deepEqual(got, [{ theme: 'dark', accent: 'rose' }]);
  assert.equal(desktopBridge(undefined).setAppearance({ theme: 'dark', accent: 'teal' }), undefined, 'zonder app: niets');
});

test('de pop-up van losse herinneringen: alleen een desktop-app die het kent; aan/uit gaat als echte true/false', async () => {
  const old = desktopBridge({ testNotification: async () => ({ ok: true }) });
  assert.equal(old.canAlertPopup(), false, 'een desktop-app van vóór 0.14');
  assert.deepEqual(await old.setAlertPopup(true), { ok: false });
  assert.deepEqual(await old.testAlert(), { ok: false });
  const sent = [];
  const b = desktopBridge({ setAlertPopup: async (on) => { sent.push(on); return { ok: true }; }, testAlert: async () => ({ ok: true }) });
  assert.equal(b.canAlertPopup(), true);
  assert.deepEqual(await b.setAlertPopup('ja'), { ok: true });
  await b.setAlertPopup(false);
  assert.deepEqual(sent, [false, false], 'alleen echt true zet de pop-up aan');
  await b.setAlertPopup(true);
  assert.deepEqual(sent, [false, false, true]);
  assert.deepEqual(await b.testAlert(), { ok: true });
});

test('het losse venster Taak toevoegen herkent zichzelf aan ?desktop=quickadd', () => {
  assert.equal(isDesktopQuickAdd('?desktop=quickadd'), true);
  assert.equal(isDesktopQuickAdd('?desktop=iets'), false);
  assert.equal(isDesktopQuickAdd(''), false);
});

test('de badge: open taken van vandaag en te laat, alleen opnieuw als het aantal verandert', () => {
  const tasks = new Map([
    ['a', { due: { date: '2026-11-20T14:00' } }], ['b', { due: { date: '2026-11-19' } }],
    ['c', { due: { date: '2026-11-20' }, checked: true }], ['d', { due: { date: '2026-11-21' } }], ['e', {}],
  ]);
  assert.equal(todayCount({ tasks }, '2026-11-20'), 2);
  const listeners = [];
  const store = { ready: true, me: { id: 'u' }, view: { tasks }, subscribe: (fn) => { listeners.push(fn); return () => {}; } };
  const sent = [];
  watchBadge({ store, bridge: { available: true, setBadge: (n) => sent.push(n) }, today: () => '2026-11-20' });
  listeners[0]();
  tasks.set('f', { due: { date: '2026-11-20' } });
  listeners[0]();
  assert.deepEqual(sent, [2, 3]);
  assert.equal(typeof watchBadge({ store, bridge: { available: false } }), 'function', 'zonder app: niets');
});

test('de badge: na middernacht telt een taak van morgen mee, ook als er in de store niets verandert', async () => {
  const tasks = new Map([['a', { due: { date: '2026-11-21' } }]]);
  const store = { ready: true, me: { id: 'u' }, view: { tasks }, subscribe: () => () => {} };
  let day = '2026-11-20';
  const sent = [];
  const stop = watchBadge({ store, bridge: { available: true, setBadge: (n) => sent.push(n) }, today: () => day, every: 5 });
  day = '2026-11-21';
  await new Promise((r) => setTimeout(r, 40));
  stop();
  assert.deepEqual(sent, [0, 1]);
});

test('spraak: in de desktop-app geen microfoon (Electron heeft geen spraakdienst)', () => {
  assert.equal(voiceSupport({ webkitSpeechRecognition: function x() {} }), 'browser');
  assert.equal(voiceSupport({ webkitSpeechRecognition: function x() {}, TickoryDesktop: {} }), null);
});
