// "Nu bijwerken": de melding na afloop, en de brug naar de Android-app (updateAppNow en het voorval tickory-app-update).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateNowMessage } from './updateNow.js';
import { APP_UPDATE_EVENT, androidBridge } from './android.js';
import { setLanguage } from './i18n.js';

test('de melding: wordt bijgewerkt, al de app van de server, en wat er mis kan gaan', () => {
  setLanguage('nl');
  assert.deepEqual(updateNowMessage({ state: 'installing', version: '0.14.3', server: '0.14.3' }, true),
    { text: 'De app wordt bijgewerkt naar 0.14.3. Tickory sluit zo even; tik daarna op de melding om hem weer te openen.', error: false });
  const latest = updateNowMessage({ state: 'latest', version: '0.14.2', server: '0.14.2' }, true);
  assert.equal(latest.error, false);
  assert.match(latest.text, /^Bijgewerkt\. Je hebt de app van je server: 0\.14\.2\. .*\(nu 0\.14\.2\)\.$/);
  assert.match(updateNowMessage({ state: 'no_apk', version: '0.14.3' }, true).text, /versie 0\.14\.3, maar kan de app/);
  assert.match(updateNowMessage({ state: 'other_signer', version: '0.14.3' }, true).text, /anders ondertekend/);
  assert.match(updateNowMessage({ state: 'disabled' }, true).text, /werkt zichzelf niet bij/);
  assert.deepEqual(updateNowMessage({ state: 'offline' }, true), { text: 'Geen verbinding met de server. Probeer het later nog eens.', error: true });
  assert.deepEqual(updateNowMessage({ state: 'failed' }, true), { text: 'Bijwerken van de app lukte niet. Probeer het later nog eens.', error: true });
  for (const state of ['no_apk', 'other_signer', 'disabled', 'offline', 'failed']) assert.equal(updateNowMessage({ state, version: '0.14.3' }, true).error, true, state);
});

test('de melding zonder Android-app (browser, desktop, een oudere app): gesynchroniseerd of geen verbinding', () => {
  setLanguage('nl');
  assert.deepEqual(updateNowMessage(null, true), { text: 'Bijgewerkt.', error: false });
  assert.deepEqual(updateNowMessage(null, false), { text: 'Geen verbinding met de server. Probeer het later nog eens.', error: true });
  assert.equal(updateNowMessage({ state: 'iets anders' }, true).text, 'Bijgewerkt.');
  // een onleesbare versie komt niet in de tekst
  assert.equal(updateNowMessage({ state: 'latest', version: '<b>', server: '0.14.2' }, true).text, 'Bijgewerkt.');
  assert.ok(!updateNowMessage({ state: 'installing', version: '<b>x</b>' }, true).text.includes('<b>'));
});

test('in het Engels', () => {
  setLanguage('en');
  assert.deepEqual(updateNowMessage(null, true), { text: 'Up to date.', error: false });
  assert.match(updateNowMessage({ state: 'latest', version: '0.14.2', server: '0.14.2' }, true).text, /^Up to date\. You have the app of your server: 0\.14\.2\./);
  assert.match(updateNowMessage({ state: 'installing', version: '0.14.3' }, true).text, /updated to 0\.14\.3/);
  setLanguage('nl');
});

/** Een nagebootst venster met voorvallen, en een nagebootste Android-app die antwoordt zoals MainActivity.notifyAppUpdate. */
function fakeWindow() {
  const target = new EventTarget();
  return { addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target), dispatchEvent: target.dispatchEvent.bind(target) };
}

test('de brug: updateAppNow wacht op het antwoord van de app, en zonder app of antwoord null', async () => {
  const win = fakeWindow();
  let calls = 0;
  const host = { updateAppNow() { calls += 1; setTimeout(() => win.dispatchEvent(new CustomEvent(APP_UPDATE_EVENT, { detail: { state: 'latest', version: '0.14.2', server: '0.14.2' } })), 1); } };
  const bridge = androidBridge(host);
  assert.equal(bridge.canUpdateAppNow(), true);
  assert.deepEqual(await bridge.updateAppNow(win), { state: 'latest', version: '0.14.2', server: '0.14.2' });
  assert.equal(calls, 1);

  // een oudere app zonder updateAppNow, of geen app
  assert.equal(androidBridge({}).canUpdateAppNow(), false);
  assert.equal(await androidBridge({}).updateAppNow(win), null);
  assert.equal(await androidBridge(undefined).updateAppNow(win), null);
  // de app antwoordt niet (gesloten voor het bijwerken): na de wachttijd null
  assert.equal(await androidBridge({ updateAppNow() {} }).updateAppNow(win, 5), null);
  // een fout in de app breekt niets
  assert.equal(await androidBridge({ updateAppNow() { throw new Error('kapot'); } }).updateAppNow(win, 5), null);
});
