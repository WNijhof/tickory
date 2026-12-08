// Herinneringen (losse herinneringen, SPEC 5r) in een echte browser, tegen de echte server: de regel in de zijbalk en de lege staat,
// een herinnering maken (elk uur, eenmalig met een snelle keuze en een vooraankondiging, elke week op gekozen dagen, elke maand op de
// laatste vrijdag), wat niet mag (geen titel, een tijd die voorbij is), Meer › Volgende overslaan, Afronden en Weer inplannen, bewerken
// (het tijdstip anders: overslaan vervalt), labels en zoeken, een herinnering van een ander apparaat en #alert=, privé voor een ander,
// verwijderen, en op een telefoon de "+" en het venster over de hele breedte. Wordt aangeroepen vanuit scripts/e2e.ts.

import assert from 'node:assert/strict';
import { clockMinutes, fromClockMinutes, nextAlertAt } from '../shared/alerts.js';
import { createSession } from '../server/users.ts';

const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const plusDays = (n: number) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return dayOf(d); };
const nowFloating = () => { const d = new Date(); return `${dayOf(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

export async function alertsScenario(c: any) {
  const { send, evaluate, waitFor, step, shot, sleep, js, SYNCED, db, alice, bob, syncAs, serverState, click, clickText, nav } = c;
  const aliceToken = createSession(db, alice.id, 'Controle herinneringen').token;
  const bobToken = createSession(db, bob.id, 'Bob herinneringen').token;
  let k = 0;
  const as = async (token: string, commands: [string, object][], expectOk = true) => {
    const res = await syncAs(token, 'e2e-alerts', commands.map(([type, args]) => ({ type, uuid: `e2e-alert-${String(++k).padStart(5, '0')}`, args })));
    assert.equal(res.status, 200);
    const body = await res.json();
    if (expectOk) for (const [uuid, s] of Object.entries(body.sync_status)) assert.equal(s, 'ok', `${uuid}: ${JSON.stringify(s)}`);
    return body;
  };
  const alerts = (who = alice.id): any[] => ((serverState(who).alerts as any[]) ?? []).filter((a) => !a.is_deleted);
  const byTitle = (title: string) => alerts().find((a) => a.title === title);
  const synced = () => waitFor(`await ${SYNCED}`, 'gesynchroniseerd', 15_000);
  const startView = await evaluate<string>(`document.getElementById('view-title').textContent`);
  const rows = () => evaluate<string[]>(`[...document.querySelectorAll('#content .alert-row .alert-headline')].map((e) => e.textContent)`);
  const groups = () => evaluate<string[]>(`[...document.querySelectorAll('#content .alert-group-title')].map((e) => e.firstChild.textContent)`);
  const LAST = `[...document.querySelectorAll('dialog[open]')].at(-1)`;
  /** Een veld in het venster invullen, met de gebeurtenis waar het venster op luistert. */
  const setField = (fk: string, value: string, event: 'input' | 'change') =>
    evaluate(`(() => { const el = document.querySelector('dialog[open] [data-fk="${fk}"]'); if (!el) throw new Error('geen veld ${fk}'); el.value = ${js(value)}; el.dispatchEvent(new Event('${event}', { bubbles: true })); })()`);
  const field = (fk: string) => evaluate<string>(`document.querySelector('dialog[open] [data-fk="${fk}"]').value`);
  const preview = () => evaluate<string>(`document.querySelector('dialog[open] [data-fk="alert-preview"]').textContent`);
  const openNew = async () => {
    await click('[data-fk="alerts-new"]');
    await waitFor(`document.querySelector('dialog[open] [data-fk="alert-editor"]')`, 'het venster Nieuwe herinnering');
  };
  const save = () => click('dialog[open] [data-fk="alert-save"]');
  const closed = () => waitFor(`!document.querySelector('dialog[open]')`, 'het venster is dicht');
  const closeToasts = () => evaluate(`document.querySelectorAll('.toast-close').forEach((b) => b.click())`);
  /** Meer › keuze, en daarna de bevestiging (als die er is) met `ok`. */
  const more = async (id: string, choice: string, ok: string | null = null) => {
    await click(`[data-fk="alert-more:${id}"]`);
    await waitFor(`${LAST}?.querySelector('.menu')`, 'het menu Meer');
    await clickText(choice, LAST);
    if (ok) {
      await waitFor(`${LAST} && !${LAST}.querySelector('.menu') && [...${LAST}.querySelectorAll('button')].some((b) => b.textContent.trim() === ${js(ok)})`, `de vraag "${ok}"`);
      await clickText(ok, LAST);
    }
  };

  // ---- de regel in de zijbalk en de lege staat ----
  await nav('Herinneringen');
  await waitFor(`document.getElementById('view-title').textContent === 'Herinneringen'`, 'het scherm Herinneringen');
  assert.ok(await evaluate(`Boolean(document.querySelector('#content .empty [data-fk="alerts-empty-new"]'))`), 'een lege staat met de knop Nieuwe herinnering');
  assert.equal(await evaluate(`document.querySelector('.nav-item.active')?.dataset.fk`), 'nav-alerts');
  assert.equal(await evaluate(`getComputedStyle(document.getElementById('quick-add')).display`), 'none', 'geen balk om een taak toe te voegen');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-fk^="alerts-tab:"]')].map((b) => b.textContent)`), ['Gepland', 'Afgelopen']);
  step('herinneringen: een eigen regel in de zijbalk, een lege staat met een knop, en Gepland / Afgelopen');

  // ---- elk uur, elke 2 uur: het venster vult het volgende hele uur in en toont de volgende keren ----
  await openNew();
  await waitFor(`document.activeElement?.dataset.fk === 'alert-title'`, 'de titel heeft de focus');
  assert.match(await field('alert-time'), /^\d\d:00$/, 'een nieuwe herinnering begint op een heel uur');
  await setField('alert-title', 'Water drinken', 'input');
  await setField('alert-freq', 'hourly', 'change');
  await waitFor(`document.querySelector('dialog[open] [data-fk="alert-interval"]')`, 'hoe vaak');
  await setField('alert-interval', '2', 'input');
  await waitFor(`document.querySelector('dialog[open] [data-fk="alert-preview"]').textContent.includes('Elke 2 uur')`, 'het voorbeeld zegt "Elke 2 uur"');
  assert.equal(await evaluate(`document.querySelectorAll('dialog[open] .alert-preview-times li').length`), 3, 'de volgende drie keren');
  await save();
  await closed();
  await synced();
  const water = byTitle('Water drinken');
  assert.ok(water, 'op de server');
  assert.deepEqual(water.repeat, { freq: 'hourly', interval: 2 });
  assert.equal(water.until, null);
  assert.equal(water.advance, null);
  assert.match(water.at, /T\d\d:00$/);
  assert.ok(water.at > nowFloating(), 'in de toekomst');
  step('herinneringen: elk uur, elke 2 uur, met het volgende hele uur als begin en de volgende drie keren in het voorbeeld');

  // ---- eenmalig, met de snelle keuze Morgenochtend en een vooraankondiging ----
  const tomorrow = plusDays(1);
  await openNew();
  await setField('alert-title', 'Tandarts bellen', 'input');
  await setField('alert-description', 'Afspraak verzetten\ntweede regel', 'input');
  await click('dialog[open] [data-fk="alert-quick:tomorrow"]');
  assert.equal(await field('alert-date'), tomorrow);
  assert.equal(await field('alert-time'), '09:00');
  await setField('alert-advance', '15', 'change');
  await waitFor(`document.querySelector('dialog[open] [data-fk="alert-preview"]').textContent.includes('vooraankondiging')`, 'de vooraankondiging in het voorbeeld');
  assert.match(await preview(), /Eenmalig/);
  await save();
  await closed();
  await synced();
  const dentist = byTitle('Tandarts bellen');
  assert.equal(dentist.at, `${tomorrow}T09:00`);
  assert.equal(dentist.repeat, null);
  assert.equal(dentist.advance, 15);
  assert.equal(dentist.description, 'Afspraak verzetten\ntweede regel');
  assert.deepEqual(await rows(), ['Water drinken', 'Tandarts bellen'], 'op volgorde van de volgende keer');
  assert.deepEqual(await groups(), water.at.slice(0, 10) === dayOf(new Date()) ? ['Vandaag', 'Morgen'] : ['Morgen']);
  assert.equal(await evaluate(`document.querySelector('.alert-row[data-id="${dentist.id}"] .alert-snippet').textContent`), 'Afspraak verzetten', 'de eerste regel van de beschrijving');
  assert.equal(await evaluate(`document.querySelector('.alert-row[data-id="${dentist.id}"] .alert-clock').textContent`), '09:00');
  step('herinneringen: eenmalig met "Morgenochtend" en 15 minuten vooraankondiging; de lijst in groepen, op volgorde, met de tijd groot en de eerste regel van de beschrijving');

  // ---- elke week op maandag en donderdag; elke maand op de laatste vrijdag ----
  let monday = 1;
  while (new Date(`${plusDays(monday)}T12:00`).getDay() !== 1) monday += 1;
  await openNew();
  await setField('alert-title', 'Vuilnis buiten', 'input');
  await setField('alert-date', plusDays(monday), 'change');
  await setField('alert-time', '19:00', 'change');
  await setField('alert-freq', 'weekly', 'change');
  await waitFor(`document.querySelector('dialog[open] [data-fk="alert-day:1"]')?.getAttribute('aria-pressed') === 'true'`, 'de weekdag van het begin staat aan');
  await click('dialog[open] [data-fk="alert-day:4"]');
  await waitFor(`document.querySelector('dialog[open] [data-fk="alert-preview"]').textContent.includes('Elke week op ma, do')`, 'het voorbeeld zegt "Elke week op ma, do"');
  await save();
  await closed();
  await openNew();
  await setField('alert-title', 'Huur betalen', 'input');
  await setField('alert-date', plusDays(3), 'change');
  await setField('alert-freq', 'monthly', 'change');
  await waitFor(`document.querySelector('dialog[open] [data-fk="alert-month:nth"]')`, 'de keuzes voor een maand');
  await click('dialog[open] [data-fk="alert-month:nth"]');
  await setField('alert-nth', '-1', 'change');
  await setField('alert-nth-day', '5', 'change');
  await waitFor(`document.querySelector('dialog[open] [data-fk="alert-preview"]').textContent.includes('Elke maand op de laatste vrijdag')`, 'het voorbeeld zegt "op de laatste vrijdag"');
  await save();
  await closed();
  await synced();
  assert.deepEqual(byTitle('Vuilnis buiten').repeat, { freq: 'weekly', byweekday: [1, 4] });
  assert.equal(byTitle('Vuilnis buiten').at, `${plusDays(monday)}T19:00`);
  assert.deepEqual(byTitle('Huur betalen').repeat, { freq: 'monthly', byweekday: [5], nth: -1 });
  await shot('herinneringen-breed-licht');
  step('herinneringen: elke week op maandag en donderdag, en elke maand op de laatste vrijdag, zoals het voorbeeld ze in woorden noemt');

  // ---- wat niet mag: geen titel, of een tijd die al voorbij is ----
  const count = alerts().length;
  await openNew();
  await save();
  await waitFor(`!document.querySelector('dialog[open] .alert-error').hidden`, 'een foutmelding');
  assert.equal(await evaluate(`document.querySelector('dialog[open] .alert-error').textContent`), 'Geef de herinnering een titel.');
  assert.equal(await evaluate(`document.activeElement?.dataset.fk`), 'alert-title', 'de focus naar de titel');
  await setField('alert-title', 'Te laat', 'input');
  await setField('alert-date', plusDays(-1), 'change');
  await waitFor(`document.querySelector('dialog[open] [data-fk="alert-preview"]').textContent.includes('al voorbij')`, 'het voorbeeld zegt dat het voorbij is');
  await save();
  await waitFor(`document.querySelector('dialog[open] .alert-error')?.textContent.includes('al voorbij')`, 'niet bewaard: voorbij');
  await clickText('Annuleren', LAST);
  await closed();
  await synced();
  assert.equal(alerts().length, count, 'niets bewaard');
  step('herinneringen: zonder titel of met een tijd die voorbij is wordt niets bewaard, met een duidelijke melding');

  // ---- Meer: Volgende overslaan, Afronden, Weer inplannen ----
  const waterNext = nextAlertAt(water, nowFloating())!;
  await more(water.id, 'Volgende overslaan', 'Volgende overslaan');
  await synced();
  assert.equal(byTitle('Water drinken').skip_until, fromClockMinutes(clockMinutes(waterNext)! + 1), 'de eerstvolgende keer is overgeslagen');
  assert.match(await evaluate<string>(`document.querySelector('.toast-text')?.textContent ?? ''`), /^Overgeslagen\. De volgende keer is /);
  await closeToasts();
  await more(dentist.id, 'Afronden', 'Afronden');
  await synced();
  assert.ok(byTitle('Tandarts bellen').done_at, 'afgerond op de server');
  await waitFor(`!document.querySelector('.alert-row[data-id="${dentist.id}"]')`, 'weg uit Gepland');
  await click('[data-fk="alerts-tab:done"]');
  await waitFor(`document.querySelector('.alert-row[data-id="${dentist.id}"]')`, 'onder Afgelopen');
  assert.match(await evaluate<string>(`document.querySelector('.alert-row[data-id="${dentist.id}"] .alert-meta').textContent`), /Afgerond/);
  assert.equal(await evaluate(`document.querySelector('.nav-item.active')?.dataset.fk`), 'nav-alerts-done', 'in de zijbalk Afgelopen');
  await more(dentist.id, 'Weer inplannen');
  await synced();
  assert.equal(byTitle('Tandarts bellen').done_at, null);
  await click('[data-fk="alerts-tab:active"]');
  await waitFor(`document.querySelector('.alert-row[data-id="${dentist.id}"]')`, 'weer onder Gepland');
  await closeToasts();
  step('herinneringen: Meer › Volgende overslaan, Afronden (naar Afgelopen) en Weer inplannen, op de server en in beeld');

  // ---- bewerken: op de regel tikken; alleen de titel: overslaan blijft; een ander tijdstip: overslaan vervalt ----
  await click(`.alert-row[data-id="${water.id}"] .alert-open`);
  await waitFor(`document.querySelector('dialog[open] [data-fk="alert-title"]')?.value === 'Water drinken'`, 'het venster met de herinnering');
  assert.equal(await evaluate(`document.querySelector('dialog[open] h2').textContent`), 'Herinnering bewerken');
  await setField('alert-title', 'Water drinken!', 'input');
  await save();
  await closed();
  await synced();
  assert.equal(byTitle('Water drinken!').skip_until, fromClockMinutes(clockMinutes(waterNext)! + 1), 'alleen de titel: overslaan blijft');
  await click(`.alert-row[data-id="${water.id}"] .alert-open`);
  await waitFor(`document.querySelector('dialog[open] [data-fk="alert-title"]')?.value === 'Water drinken!'`, 'opnieuw het venster');
  await setField('alert-date', plusDays(2), 'change');
  await setField('alert-time', '08:00', 'change');
  await save();
  await closed();
  await synced();
  assert.equal(byTitle('Water drinken!').at, `${plusDays(2)}T08:00`);
  assert.equal(byTitle('Water drinken!').skip_until, null, 'een ander begin: overslaan vervalt');
  step('herinneringen: bewerken door op de regel te tikken; een andere titel houdt "overslaan", een ander tijdstip begint opnieuw');

  // ---- labels en zoeken ----
  const LABEL = 'e2ealertlabel001';
  await as(aliceToken, [['label_add', { id: LABEL, name: 'Gezondheid' }]]);
  await synced();
  await waitFor(`document.querySelector('[data-fk="label:${LABEL}"]')`, 'het label komt binnen (de zijbalk, onder Labels)', 15_000);
  await click(`.alert-row[data-id="${water.id}"] .alert-open`);
  await waitFor(`document.querySelector('dialog[open] [data-fk="alert-label:${LABEL}"]')`, 'het label in het venster');
  await shot('herinnering-bewerken-breed-licht');
  await click(`dialog[open] [data-fk="alert-label:${LABEL}"]`);
  await save();
  await closed();
  await synced();
  assert.deepEqual(byTitle('Water drinken!').labels, [LABEL]);
  await waitFor(`document.querySelector('[data-fk="nav-alerts-label:${LABEL}"]')`, 'het label onder Herinneringen in de zijbalk');
  await click(`[data-fk="nav-alerts-label:${LABEL}"]`);
  await waitFor(`document.getElementById('view-title').textContent === 'Gezondheid'`, 'de herinneringen met dat label');
  assert.deepEqual(await rows(), ['Water drinken!']);
  await nav('Herinneringen');
  await waitFor(`document.getElementById('view-title').textContent === 'Herinneringen'`, 'weer alle');
  await evaluate(`(() => { const el = document.querySelector('[data-fk="alerts-search"]'); el.value = 'HUUR'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor(`document.querySelectorAll('#content .alert-row').length === 1`, 'zoeken');
  assert.deepEqual(await rows(), ['Huur betalen']);
  await evaluate(`(() => { const el = document.querySelector('[data-fk="alerts-search"]'); el.value = 'gezondheid'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor(`document.querySelectorAll('#content .alert-row').length === 1 && document.querySelector('#content .alert-headline').textContent === 'Water drinken!'`, 'zoeken op een label');
  await evaluate(`(() => { const el = document.querySelector('[data-fk="alerts-search"]'); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor(`document.querySelectorAll('#content .alert-row').length === 4`, 'alles weer');
  step('herinneringen: een label kiezen in het venster, het label onder Herinneringen in de zijbalk, en zoeken op titel en label');

  // ---- van een ander apparaat, en #alert=<id> (een melding of de pop-up op Android) ----
  await as(aliceToken, [['alert_add', { id: 'e2ealertextern01', title: 'Van de telefoon', at: `${plusDays(1)}T07:30` }]]);
  await waitFor(`document.querySelector('.alert-row[data-id="e2ealertextern01"]')`, 'de herinnering van de telefoon komt binnen', 15_000);
  await evaluate(`location.hash = '#alert=e2ealertextern01'`);
  await waitFor(`document.querySelector('dialog[open] [data-fk="alert-title"]')?.value === 'Van de telefoon'`, '#alert= opent de herinnering');
  assert.equal(await evaluate(`location.hash`), '', 'het adres weer schoon');
  step('herinneringen: een herinnering van een ander apparaat komt vanzelf binnen, en #alert=<id> opent haar');

  // ---- verwijderen vanuit het venster ----
  await click('dialog[open] [data-fk="alert-delete"]');
  await waitFor(`${LAST}?.textContent.includes('Herinnering verwijderen?')`, 'de vraag');
  await clickText('Verwijderen', LAST);
  await closed();
  await synced();
  assert.equal(alerts().find((a) => a.id === 'e2ealertextern01'), undefined, 'weg op de server');
  await waitFor(`!document.querySelector('.alert-row[data-id="e2ealertextern01"]')`, 'weg uit de lijst');
  step('herinneringen: verwijderen vanuit het venster, na een vraag');

  // ---- privé: een ander ziet ze niet en kan ze niet wijzigen ----
  assert.equal(alerts(bob.id).length, 0, 'Bob ziet de herinneringen van Alice niet');
  const refused = await as(bobToken, [['alert_update', { id: water.id, title: 'Gekaapt' }]], false);
  assert.notEqual(Object.values(refused.sync_status)[0], 'ok', 'Bob kan ze niet wijzigen');
  assert.equal(byTitle('Water drinken!').title, 'Water drinken!');
  step('herinneringen: privé, een ander ziet en wijzigt ze niet');

  // ---- telefoon: de "+" maakt een herinnering, het venster vult de breedte, tikvlakken van 44 px ----
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  assert.equal(await evaluate(`document.documentElement.scrollWidth`), 390, 'geen horizontaal scrollen');
  // op een telefoon (ook de Android-app) bereik je Herinneringen via Bladeren: de zijbalk als scherm boven de balk
  await click('[data-tab="today"]');
  await waitFor(`document.body.dataset.route === 'today'`, 'naar Vandaag');
  await click('[data-tab="browse"]');
  await waitFor(`document.body.classList.contains('nav-open') && getComputedStyle(document.getElementById('sidebar')).visibility === 'visible'`, 'Bladeren open');
  await sleep(300);
  await click('#sidebar [data-fk="nav-alerts"]');
  await waitFor(`!document.body.classList.contains('nav-open') && document.body.dataset.route === 'alerts' && document.querySelector('#content .alert-row')`, 'Herinneringen via Bladeren');
  await waitFor(`!document.getElementById('fab').hidden`, 'de ronde knop "+"');
  assert.equal(await evaluate(`document.getElementById('fab').getAttribute('aria-label')`), 'Nieuwe herinnering');
  const small = await evaluate<string[]>(`[...document.querySelectorAll('#content button, #content input')].filter((e) => e.offsetParent !== null && !e.classList.contains('alert-open')).map((e) => { const r = e.getBoundingClientRect(); return r.height < 44 ? (e.dataset.fk || e.textContent || e.className) + ' ' + Math.round(r.height) : null; }).filter(Boolean)`);
  assert.deepEqual(small, [], 'tikvlakken van minstens 44 px');
  await click('#fab');
  await waitFor(`document.querySelector('dialog[open] [data-fk="alert-editor"]')`, 'de "+" opent een nieuwe herinnering');
  await sleep(200);
  assert.equal(await evaluate(`Math.round(document.querySelector('dialog[open]').getBoundingClientRect().width)`), 390, 'het venster vult de breedte');
  assert.equal(await evaluate(`document.documentElement.scrollWidth`), 390, 'ook met het venster open');
  await setField('alert-freq', 'monthly', 'change');
  await click('dialog[open] [data-fk="alert-month:dates"]');
  await sleep(100);
  const smallDialog = await evaluate<string[]>(`[...document.querySelectorAll('dialog[open] .alert-chip, dialog[open] .alert-date-cell, dialog[open] .dialog-buttons .button')].filter((e) => e.offsetParent !== null).map((e) => { const r = e.getBoundingClientRect(); return r.height < 40 ? (e.dataset.fk || e.textContent) + ' ' + Math.round(r.height) : null; }).filter(Boolean)`);
  assert.deepEqual(smallDialog, [], 'knoppen in het venster zijn groot genoeg om te tikken');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await sleep(200);
  await shot('herinnering-telefoon-donker');
  await clickText('Annuleren', LAST);
  await closed();
  await shot('herinneringen-telefoon-donker');
  await send('Emulation.setEmulatedMedia', { features: [] });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await sleep(200);
  step('herinneringen: op een telefoon via Bladeren te bereiken; de "+" maakt een herinnering, het venster vult de breedte en alles is goed aan te tikken; ook in het donker');

  // ---- opruimen: de onderdelen hierna rekenen op hun eigen labels en lijsten ----
  await as(aliceToken, [...alerts().map((a) => ['alert_delete', { id: a.id }] as [string, object]), ['label_delete', { id: LABEL }]]);
  await synced();
  await waitFor(`!document.querySelector('#content .alert-row')`, 'de lijst is weer leeg', 15_000);
  if (startView && startView !== 'Herinneringen') {
    await nav(startView).catch(() => {});
  }
}
