// Losse herinneringen op de server (SPEC 5r): ze zijn privé, de controles, labels (alleen eigen, en weg als het label verdwijnt), de
// grens per gebruiker, verwijderen met het account, en de meldingen in de browser (Web Push): op het moment zelf, één keer, een
// vooraankondiging apart, een herhaling elke keer, en niet na Klaar of Overslaan. Alle namen en teksten zijn verzonnen.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { audienceSince, handleSync } from './sync.ts';
import type { Command, SyncResponse } from './sync.ts';
import { LIMITS } from './limits.ts';
import { createPush } from './push.ts';
import { deleteAccount } from './accountDelete.ts';
import { addUser, freshDb, pushDevice } from './testutil.ts';
import { createSession } from './users.ts';
import type { UserRow } from './users.ts';

type Row = Record<string, any>;

let n = 0;
const cmd = (type: string, args: Record<string, unknown> = {}): Command => ({ type, uuid: `alert-${String(++n).padStart(8, '0')}`, args });
const run = (db: DatabaseSync, as: UserRow, commands: Command[], token = '*'): SyncResponse => handleSync(db, { sync_token: token, commands }, as.id);
const code = (res: SyncResponse, c: Command): string => { const s = res.sync_status[c.uuid]; return s === 'ok' ? 'ok' : (s as Row).error_code; };
const ok = (res: SyncResponse, ...cs: Command[]) => { for (const c of cs) assert.equal(code(res, c), 'ok', `${c.type}: ${JSON.stringify(res.sync_status[c.uuid])}`); };
const err = (res: SyncResponse, c: Command, expected: string) => assert.equal(code(res, c), expected, `${c.type}: ${JSON.stringify(res.sync_status[c.uuid])}`);
const alerts = (res: SyncResponse): Row[] => res.alerts as Row[];

function world() {
  const db = freshDb();
  return { db, anna: addUser(db, 'anna', 'Anna'), bram: addUser(db, 'bram', 'Bram') };
}
const PILLS = { id: 'alert-pillen-01', title: 'Pillen innemen', at: '2026-12-08T08:00', repeat: { freq: 'daily' } };

test('een herinnering toevoegen: eigenaar is de gebruiker, standaardwaarden, tijdstempels', () => {
  const { db, anna } = world();
  const c = cmd('alert_add', { id: 'alert-minimaal-1', at: '2026-12-10T09:30' });
  const res = run(db, anna, [c]);
  ok(res, c);
  const r = alerts(res)[0];
  assert.deepEqual(
    [r.title, r.description, r.at, r.repeat, r.until, r.advance, r.skip_until, r.done_at, r.labels, r.owner_id, r.is_deleted],
    ['', '', '2026-12-10T09:30', null, null, null, null, null, [], anna.id, false],
  );
  assert.ok(r.created_at && r.updated_at);
  const full = cmd('alert_add', { ...PILLS, description: 'Met water, ná het ontbijt', until: '2027-01-31', advance: 15 });
  ok(run(db, anna, [full]), full);
  const back = alerts(run(db, anna, [])).find((x) => x.id === PILLS.id)!;
  assert.deepEqual([back.repeat, back.until, back.advance, back.description], [{ freq: 'daily' }, '2027-01-31', 15, 'Met water, ná het ontbijt']);
});

test('zonder tijdstip of met een kapotte regel: geweigerd', () => {
  const { db, anna } = world();
  const bad = (args: Record<string, unknown>, expected = 'INVALID_ARG') => { const c = cmd('alert_add', { id: `alert-slecht-${String(++n).padStart(4, '0')}`, ...args }); err(run(db, anna, [c]), c, expected); };
  bad({}, 'MISSING_ARG');
  bad({ at: '2026-02-30T09:00' });
  bad({ at: '2026-12-08' });
  bad({ at: '2026-12-08T09:00', repeat: { freq: 'minutely' } });
  bad({ at: '2026-12-08T09:00', repeat: { freq: 'weekly', byweekday: [0] } });
  bad({ at: '2026-12-08T09:00', repeat: { freq: 'monthly', nth: 2 } });
  bad({ at: '2026-12-08T09:00', until: '2026-12-08T10:00' });
  bad({ at: '2026-12-08T09:00', advance: 0 });
  bad({ at: '2026-12-08T09:00', advance: 60 * 24 * 7 + 1 });
  bad({ at: '2026-12-08T09:00', done_at: 'straks' });
  bad({ at: '2026-12-08T09:00', title: 'x'.repeat(201) });
  bad({ at: '2026-12-08T09:00', labels: 'spoed' });
  bad({ at: '2026-12-08T09:00', kleur: 'rood' }, 'UNKNOWN_ARG');
  assert.deepEqual(alerts(run(db, anna, [])), []);
});

test('een herinnering is privé: een ander ziet, wijzigt of verwijdert haar niet, ook niet met haar id', () => {
  const { db, anna, bram } = world();
  ok(run(db, anna, [cmd('alert_add', PILLS)]));
  assert.deepEqual(alerts(run(db, bram, [])), []);
  const u = cmd('alert_update', { id: PILLS.id, title: 'Van Bram' });
  err(run(db, bram, [u]), u, 'NOT_FOUND');
  const d = cmd('alert_delete', { id: PILLS.id });
  err(run(db, bram, [d]), d, 'NOT_FOUND');
  assert.equal(alerts(run(db, anna, [])).find((x) => x.id === PILLS.id)!.title, 'Pillen innemen');
  const takeOver = cmd('alert_update', { id: PILLS.id, owner_id: bram.id });
  assert.notEqual(code(run(db, anna, [takeOver]), takeOver), 'ok', 'de eigenaar zet je niet zelf');
  // wie er iets van hoort bij een wijziging (realtime): de eigenaar, ook als het signaal door iemand anders wordt opgehaald
  const since = Number(String(run(db, anna, []).sync_token).split('-').at(-1));
  assert.ok(Number.isInteger(since) && since > 0);
  ok(run(db, anna, [cmd('alert_update', { id: PILLS.id, title: 'Vitamine' })]));
  const told = audienceSince(db, since, bram.id);
  assert.equal(told.has(anna.id), true, 'Anna hoort dat haar herinnering veranderde');
  assert.equal(audienceSince(db, since + 1, bram.id).has(anna.id), false, 'zonder wijziging daarna: niets');
});

test('Klaar, Overslaan en weer terug: gewone wijzigingen; verwijderen is zacht en komt als spoor mee', () => {
  const { db, anna } = world();
  ok(run(db, anna, [cmd('alert_add', PILLS)]));
  const token = run(db, anna, []).sync_token;
  const skip = cmd('alert_update', { id: PILLS.id, skip_until: '2026-12-09T08:01' });
  const done = cmd('alert_update', { id: PILLS.id, done_at: '2026-12-09T10:00:00.000Z' });
  ok(run(db, anna, [skip, done]), skip, done);
  const again = cmd('alert_update', { id: PILLS.id, done_at: null, skip_until: null });
  ok(run(db, anna, [again]), again);
  const del = cmd('alert_delete', { id: PILLS.id });
  ok(run(db, anna, [del]), del);
  const delta = alerts(run(db, anna, [], token));
  assert.deepEqual(delta.map((x) => [x.id, x.is_deleted]), [[PILLS.id, true]]);
  assert.deepEqual(alerts(run(db, anna, [])), [], 'een volledige sync laat het verwijderde weg');
});

test('labels: alleen je eigen; een label dat verdwijnt gaat ook van de herinnering af', () => {
  const { db, anna, bram } = world();
  ok(run(db, anna, [cmd('label_add', { id: 'label-anna-thuis', name: 'thuis' }), cmd('label_add', { id: 'label-anna-werk1', name: 'werk' })]));
  ok(run(db, bram, [cmd('label_add', { id: 'label-bram-eigen', name: 'bram' })]));
  const foreign = cmd('alert_add', { ...PILLS, labels: ['label-bram-eigen'] });
  err(run(db, anna, [foreign]), foreign, 'NOT_FOUND');
  const unknown = cmd('alert_add', { ...PILLS, labels: ['label-bestaat-niet'] });
  err(run(db, anna, [unknown]), unknown, 'NOT_FOUND');
  const good = cmd('alert_add', { ...PILLS, labels: ['label-anna-thuis', 'label-anna-werk1'] });
  ok(run(db, anna, [good]), good);
  const gone = cmd('label_delete', { id: 'label-anna-thuis' });
  ok(run(db, anna, [gone]), gone);
  assert.deepEqual(alerts(run(db, anna, [])).find((x) => x.id === PILLS.id)!.labels, ['label-anna-werk1']);
});

test('grens per gebruiker: daarboven LIMIT_REACHED; een verwijderde telt niet mee; een ander heeft een eigen grens', () => {
  const { db, anna, bram } = world();
  const before = LIMITS.alertsPerUser;
  LIMITS.alertsPerUser = 3;
  try {
    const add = (i: number) => cmd('alert_add', { id: `alert-grens-${String(i).padStart(4, '0')}`, at: '2026-12-10T09:00' });
    ok(run(db, anna, [add(1), add(2), add(3)]));
    const fourth = add(4);
    err(run(db, anna, [fourth]), fourth, 'LIMIT_REACHED');
    ok(run(db, anna, [cmd('alert_delete', { id: 'alert-grens-0001' })]));
    const again = add(5);
    ok(run(db, anna, [again]), again);
    const bramsOwn = cmd('alert_add', { id: 'alert-van-bram-1', at: '2026-12-10T09:00' });
    ok(run(db, bram, [bramsOwn]), bramsOwn);
  } finally {
    LIMITS.alertsPerUser = before;
  }
});

test('met het account verdwijnen ook de herinneringen', () => {
  const { db, anna, bram } = world();
  ok(run(db, anna, [cmd('alert_add', PILLS)]));
  ok(run(db, bram, [cmd('alert_add', { id: 'alert-van-bram-2', at: '2026-12-10T09:00' })]));
  db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(bram.id); // twee beheerders: Anna is niet de laatste
  deleteAccount(db, anna.id);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM alerts WHERE owner_id = ?').get(anna.id) as Row).n, 0);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM alerts WHERE owner_id = ?').get(bram.id) as Row).n, 1);
});

// ---------- meldingen in de browser ----------

const at = (iso: string) => Date.parse(iso);

function pushWorld() {
  const { db, anna, bram } = world();
  const state = { clock: at('2026-12-08T06:00:00Z') };
  const sent: { url: string; body: Buffer }[] = [];
  const fetchFn = (async (url: string, init: any) => {
    sent.push({ url, body: init.body });
    return new Response(null, { status: 201 });
  }) as unknown as typeof fetch;
  const push = createPush({ db, fetch: fetchFn, now: () => state.clock, defaultTimeZone: 'Europe/Amsterdam' });
  const device = (user: UserRow, name: string) => {
    const d = pushDevice(name);
    push.subscribe(user.id, createSession(db, user.id, name).id, d.subscription);
    return { received: () => sent.filter((s) => s.url === d.subscription.endpoint).map((s) => JSON.parse(d.decrypt(s.body)) as Row) };
  };
  const exec = (as: UserRow, ...commands: Command[]) => ok(run(db, as, commands), ...commands);
  return { db, anna, bram, push, state, device, exec };
}

test('push: een eenmalige herinnering op het moment zelf, één keer, met titel en een link; niet naar een ander', async () => {
  const w = pushWorld();
  const phone = w.device(w.anna, 'telefoon');
  const bramPhone = w.device(w.bram, 'bram');
  w.exec(w.anna, cmd('alert_add', { id: 'alert-push-0001', title: '', description: '\nBel de garage\nover de APK', at: '2026-12-08T09:00' }));
  w.state.clock = at('2026-12-08T07:59:59Z'); // 08:59:59 in Amsterdam
  assert.equal((await w.push.tick()).due, 0);
  w.state.clock = at('2026-12-08T08:00:00Z');
  assert.equal((await w.push.tick()).due, 1);
  assert.equal((await w.push.tick()).due, 0, 'niet nog een keer');
  const [m] = phone.received();
  assert.deepEqual([m.type, m.id, m.alert_id, m.title, m.moment, m.at, m.advance], ['alert-reminder', 'alert:alert-push-0001', 'alert-push-0001', 'Bel de garage', '2026-12-08T09:00', '2026-12-08T09:00', false]);
  assert.equal(bramPhone.received().length, 0);
});

test('push: de vooraankondiging apart, daarna de keer zelf; een herhaling elke keer; te laat niet meer', async () => {
  const w = pushWorld();
  const phone = w.device(w.anna, 'telefoon');
  w.exec(w.anna, cmd('alert_add', { id: 'alert-push-0002', title: 'Vergadering', at: '2026-12-01T10:00', repeat: { freq: 'weekly', byweekday: [2, 4] }, advance: 30 }));
  w.state.clock = at('2026-12-08T08:30:00Z'); // dinsdag 09:30: de vooraankondiging
  assert.equal((await w.push.tick()).due, 1);
  assert.deepEqual([phone.received().at(-1).id, phone.received().at(-1).moment, phone.received().at(-1).at, phone.received().at(-1).advance], ['alert-advance:alert-push-0002', '2026-12-08T09:30', '2026-12-08T10:00', true]);
  w.state.clock = at('2026-12-08T09:00:00Z'); // 10:00: de keer zelf
  assert.equal((await w.push.tick()).due, 1);
  assert.equal(phone.received().at(-1).id, 'alert:alert-push-0002');
  w.state.clock = at('2026-12-09T09:00:00Z'); // woensdag: niets
  assert.equal((await w.push.tick()).due, 0);
  w.state.clock = at('2026-12-10T09:40:00Z'); // donderdag 10:40: de keer van 10:00 is 40 minuten te laat, de vooraankondiging 70
  assert.equal((await w.push.tick()).due, 1, 'de keer van 10:00; de vooraankondiging van 9:30 is meer dan een uur oud');
  w.state.clock = at('2026-12-15T11:30:00Z'); // de dinsdag erna 12:30: te laat
  assert.equal((await w.push.tick()).due, 0);
  assert.equal(phone.received().length, 3);
});

test('push: niet na Klaar, niet een overgeslagen keer, niet na de einddatum, niet verwijderd', async () => {
  const w = pushWorld();
  const phone = w.device(w.anna, 'telefoon');
  w.exec(w.anna,
    cmd('alert_add', { id: 'alert-push-done', at: '2026-12-01T09:00', repeat: { freq: 'daily' }, done_at: '2026-12-07T12:00:00.000Z' }),
    cmd('alert_add', { id: 'alert-push-skip', at: '2026-12-01T09:00', repeat: { freq: 'daily' }, skip_until: '2026-12-08T09:01' }),
    cmd('alert_add', { id: 'alert-push-ends', at: '2026-12-01T09:00', repeat: { freq: 'daily' }, until: '2026-12-07' }),
    cmd('alert_add', { id: 'alert-push-gone', at: '2026-12-08T09:00' }),
    cmd('alert_delete', { id: 'alert-push-gone' }),
  );
  w.state.clock = at('2026-12-08T08:00:00Z');
  assert.equal((await w.push.tick()).due, 0);
  w.state.clock = at('2026-12-09T08:00:00Z'); // de dag erna: alleen de overgeslagen gaat weer af
  assert.equal((await w.push.tick()).due, 1);
  assert.deepEqual(phone.received().map((m) => m.alert_id), ['alert-push-skip']);
});

test('push: een herhaling die lang geleden begon, valt niet weg achter veel eenmalige uit het verleden', async () => {
  const w = pushWorld();
  const phone = w.device(w.anna, 'telefoon');
  const old: Command[] = [];
  for (let i = 0; i < 250; i++) old.push(cmd('alert_add', { id: `alert-oud-${String(i).padStart(5, '0')}`, at: '2026-11-20T09:00' }));
  for (let i = 0; i < old.length; i += 100) w.exec(w.anna, ...old.slice(i, i + 100));
  w.exec(w.anna, cmd('alert_add', { id: 'alert-push-lang', at: '2024-01-01T09:00', repeat: { freq: 'daily' } }));
  w.state.clock = at('2026-12-08T08:00:00Z');
  assert.equal((await w.push.tick()).due, 1);
  assert.equal(phone.received()[0].alert_id, 'alert-push-lang');
});
