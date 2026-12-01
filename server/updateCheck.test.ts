// Kijken of er een nieuwere Tickory op GitHub staat (updateCheck.ts): het antwoord van GitHub lezen, vergelijken, fouten, en het eindpunt.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from './main.ts';
import { createSchema } from './schema.ts';
import { createSession, createUser } from './users.ts';
import { APK_RETRY_MS, MAX_APK_BYTES, apkUrl, compareVersions, createApkSource, createUpdateCheck, parseRelease, RELEASES_API, serverVersion, updateCheckEnabled } from './updateCheck.ts';

const release = (extra: Record<string, unknown> = {}) => ({
  tag_name: 'v0.4.0', html_url: 'https://github.com/WNijhof/tickory/releases/tag/v0.4.0', published_at: '2026-11-20T10:00:00Z', draft: false, prerelease: false,
  assets: [
    { name: 'tickory-extension-0.4.0.zip', browser_download_url: 'https://github.com/WNijhof/tickory/releases/download/v0.4.0/tickory-extension-0.4.0.zip' },
    { name: 'tickory-0.4.0.apk', browser_download_url: 'https://github.com/WNijhof/tickory/releases/download/v0.4.0/tickory-0.4.0.apk' },
  ],
  ...extra,
});

test('versies vergelijken; de versie van deze server uit package.json', () => {
  assert.ok(compareVersions('0.4.0', '0.3.0') > 0);
  assert.ok(compareVersions('v0.3.10', '0.3.9') > 0, 'als getallen, niet als tekst');
  assert.equal(compareVersions('1.0.0', 'v1.0.0'), 0);
  assert.ok(compareVersions('onzin', '0.0.1') < 0);
  assert.match(serverVersion(), /^\d+\.\d+\.\d+$/);
  assert.equal(updateCheckEnabled({}), true, 'standaard aan');
  assert.equal(updateCheckEnabled({ UPDATE_CHECK: '0' }), false);
});

test('het antwoord van GitHub: versie, pagina en APK; alleen adressen van ons, geen concepten of voorversies', () => {
  assert.deepEqual(parseRelease(release()), {
    version: '0.4.0', url: 'https://github.com/WNijhof/tickory/releases/tag/v0.4.0', published_at: '2026-11-20T10:00:00.000Z',
    apk_url: 'https://github.com/WNijhof/tickory/releases/download/v0.4.0/tickory-0.4.0.apk',
  });
  assert.equal(parseRelease(release({ assets: [] }))?.apk_url, null, 'zonder APK: alleen de pagina');
  assert.equal(parseRelease(release({ html_url: 'https://kwaad.example/tickory' })), null, 'een vreemde pagina');
  assert.equal(parseRelease(release({ assets: [{ name: 'x.apk', browser_download_url: 'https://kwaad.example/x.apk' }] }))?.apk_url, null, 'een vreemde APK');
  assert.equal(parseRelease(release({ tag_name: 'nightly' })), null);
  assert.equal(parseRelease(release({ draft: true })), null);
  assert.equal(parseRelease(release({ prerelease: true })), null);
  assert.equal(parseRelease(null), null);
  assert.equal(parseRelease('<html>'), null);
});

test('kijken: één GET op de API zonder gegevens van de server; een nieuwere versie wordt gemeld; een fout laat de vorige uitkomst staan', async () => {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  let reply: () => Response = () => new Response(JSON.stringify(release()), { status: 200 });
  const lines: string[] = [];
  const check = createUpdateCheck({
    current: '0.3.0', log: (l) => lines.push(l), now: () => Date.parse('2026-11-21T08:00:00Z'),
    fetch: (async (url: string, init: { headers: Record<string, string> }) => { calls.push({ url, headers: init.headers }); return reply(); }) as unknown as typeof fetch,
  });
  assert.deepEqual(check.status(), { version: '0.3.0', latest: null, update_available: false, checked_at: null, enabled: true });
  await check.check();
  assert.equal(calls[0].url, RELEASES_API);
  assert.deepEqual(Object.keys(calls[0].headers).sort(), ['Accept', 'User-Agent']);
  assert.equal(calls[0].headers['User-Agent'], 'Tickory-update-check');
  const s = check.status();
  assert.equal(s.update_available, true);
  assert.equal(s.latest?.version, '0.4.0');
  assert.equal(s.checked_at, '2026-11-21T08:00:00.000Z');
  assert.equal(lines.length, 1, 'één regel in het logboek');
  await check.check();
  assert.equal(lines.length, 1, 'niet elke keer opnieuw');
  // GitHub is even niet bereikbaar: de vorige uitkomst blijft
  reply = () => { throw new Error('geen verbinding'); };
  await check.check();
  assert.equal(check.status().latest?.version, '0.4.0');
  reply = () => new Response('{}', { status: 500 });
  await check.check();
  assert.equal(check.status().update_available, true);
  // dezelfde versie als de server: niets te melden
  const same = createUpdateCheck({ current: '0.4.0', log: () => {}, fetch: (async () => new Response(JSON.stringify(release()))) as unknown as typeof fetch });
  await same.check();
  assert.equal(same.status().update_available, false);
  // nog geen enkele release (404)
  const none = createUpdateCheck({ current: '0.3.0', log: () => {}, fetch: (async () => new Response('{"message":"Not Found"}', { status: 404 })) as unknown as typeof fetch });
  await none.check();
  assert.deepEqual([none.status().latest, none.status().update_available], [null, false]);
});

test('GET /api/v1/version: voor wie is aangemeld; zonder controle de eigen versie en enabled: false', async () => {
  for (const withCheck of [false, true]) {
    const db = new DatabaseSync(':memory:');
    createSchema(db);
    const anna = createUser(db, { username: 'anna', name: 'Anna', passwordHash: 'x' });
    const updateCheck = withCheck ? createUpdateCheck({ current: '0.3.0', log: () => {}, fetch: (async () => new Response(JSON.stringify(release()))) as unknown as typeof fetch }) : null;
    if (updateCheck) await updateCheck.check();
    const app = createApp({ db, sessionSweepMs: 0, attachmentSweepMs: 0, backup: null, log: () => {}, updateCheck, updateCheckMs: 0 });
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
    try {
      const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
      assert.equal((await fetch(`${base}/api/v1/version`)).status, 401);
      const token = createSession(db, anna.id, 'Test').token;
      const body = await (await fetch(`${base}/api/v1/version`, { headers: { Authorization: `Bearer ${token}` } })).json() as any;
      if (withCheck) assert.deepEqual([body.version, body.latest.version, body.update_available, body.enabled], ['0.3.0', '0.4.0', true, true]);
      else assert.deepEqual([body.version, body.latest, body.update_available, body.enabled], [serverVersion(), null, false, false]);
    } finally {
      await app.close();
    }
  }
});

// ---------- de APK voor het stille bijwerken van de Android-app ----------

/** Iets dat op een APK lijkt: een zip (PK 03 04) van een paar kB. */
const fakeApk = (size = 4096) => { const b = Buffer.alloc(size, 7); b.writeUInt32LE(0x04034b50, 0); return b; };
const apkResponse = (body: Buffer | string, init: { status?: number; url?: string; type?: string } = {}) => {
  const res = new Response(body, { status: init.status ?? 200, headers: { 'Content-Type': init.type ?? 'application/vnd.android.package-archive' } });
  Object.defineProperty(res, 'url', { value: init.url ?? 'https://release-assets.githubusercontent.com/github-production-release-asset/1/abc' });
  return res;
};

test('de APK van precies de versie van de server: één keer bij GitHub, daarna uit het geheugen; fouten een kwartier niet opnieuw', async () => {
  assert.equal(apkUrl('0.13.4'), 'https://github.com/WNijhof/tickory/releases/download/v0.13.4/tickory-0.13.4.apk');
  let clock = Date.parse('2026-12-01T10:00:00Z');
  const calls: { url: string; headers: Record<string, string> }[] = [];
  let reply: () => Response = () => apkResponse('Not Found', { status: 404, type: 'text/plain' });
  const lines: string[] = [];
  const source = createApkSource({
    version: '0.13.4', now: () => clock, log: (l) => lines.push(l),
    fetch: (async (url: string, init: { headers: Record<string, string> }) => { calls.push({ url, headers: init.headers }); return reply(); }) as unknown as typeof fetch,
  });
  assert.equal(await source.get(), null, 'nog niet bij de release');
  assert.equal(calls[0].url, apkUrl('0.13.4'));
  assert.deepEqual(Object.keys(calls[0].headers), ['User-Agent'], 'niets over de server mee');
  assert.equal(lines.length, 1);
  reply = () => apkResponse(fakeApk());
  assert.equal(await source.get(), null, 'binnen een kwartier niet opnieuw');
  assert.equal(calls.length, 1);
  clock += APK_RETRY_MS;
  const [a, b] = await Promise.all([source.get(), source.get()]);
  assert.equal(calls.length, 2, 'tegelijk gevraagd: één download');
  assert.equal(a?.length, 4096);
  assert.equal(a, b);
  reply = () => { throw new Error('niet meer nodig'); };
  assert.equal((await source.get())?.length, 4096, 'uit het geheugen');
  assert.equal(calls.length, 2);
});

test('de APK: geen HTML-pagina, niet te groot, en alleen van GitHub', async () => {
  const tryWith = async (res: Response) => createApkSource({ version: '0.13.4', log: () => {}, fetch: (async () => res) as unknown as typeof fetch }).get();
  assert.equal(await tryWith(apkResponse('<html>inloggen bij de wifi</html>'.padEnd(2000), { type: 'text/html' })), null, 'geen zip');
  assert.equal(await tryWith(apkResponse(fakeApk(), { url: 'https://kwaad.example/x.apk' })), null, 'doorgestuurd naar een ander adres');
  assert.equal(await tryWith(apkResponse(fakeApk(), { url: 'http://objects.githubusercontent.com/x' })), null, 'zonder https');
  const big = apkResponse(fakeApk());
  big.headers.set('content-length', String(MAX_APK_BYTES + 1));
  assert.equal(await tryWith(big), null, 'te groot volgens de kop');
  assert.equal((await tryWith(apkResponse(fakeApk(), { url: 'https://github.com/WNijhof/tickory/releases/download/v0.13.4/tickory-0.13.4.apk' })))?.length, 4096, 'zonder doorsturen');
});

test('GET /api/v1/app/android: voor wie is aangemeld; 404 zonder (UPDATE_CHECK=0), 503 als de APK er nog niet is', async () => {
  for (const mode of ['off', 'missing', 'ok'] as const) {
    const db = new DatabaseSync(':memory:');
    createSchema(db);
    const anna = createUser(db, { username: 'anna', name: 'Anna', passwordHash: 'x' });
    const apkSource = mode === 'off' ? null : createApkSource({
      version: '0.13.4', log: () => {},
      fetch: (async () => (mode === 'ok' ? apkResponse(fakeApk()) : apkResponse('Not Found', { status: 404, type: 'text/plain' }))) as unknown as typeof fetch,
    });
    const app = createApp({ db, sessionSweepMs: 0, attachmentSweepMs: 0, backup: null, log: () => {}, updateCheck: null, updateCheckMs: 0, apkSource });
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
    try {
      const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
      assert.equal((await fetch(`${base}/api/v1/app/android`)).status, 401);
      const auth = { Authorization: `Bearer ${createSession(db, anna.id, 'Test').token}` };
      const res = await fetch(`${base}/api/v1/app/android`, { headers: auth });
      if (mode === 'off') assert.equal(res.status, 404);
      if (mode === 'missing') assert.deepEqual([res.status, res.headers.get('retry-after')], [503, '900']);
      if (mode === 'ok') {
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('content-type'), 'application/vnd.android.package-archive');
        assert.equal(res.headers.get('x-tickory-version'), '0.13.4');
        const body = Buffer.from(await res.arrayBuffer());
        assert.equal(body.length, 4096);
        assert.equal(body.readUInt32LE(0), 0x04034b50);
      }
      await res.body?.cancel().catch(() => {});
      assert.equal((await fetch(`${base}/api/v1/app/android`, { method: 'POST', headers: auth })).status, 405);
    } finally {
      await app.close();
    }
  }
});
