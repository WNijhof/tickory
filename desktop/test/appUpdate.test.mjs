// De regels voor het stille bijwerken naar de versie van de server (lib/appUpdate.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDLE_HIDDEN_S, IDLE_VISIBLE_S, RESUME_WINDOW_MS, feedUrl, installNow, resumeHidden, updateTarget } from '../lib/appUpdate.mjs';

test('bijwerken naar de versie van de server, alleen als die nieuwer is dan de app', () => {
  assert.equal(updateTarget({ version: '0.13.4' }, '0.13.3'), '0.13.4');
  assert.equal(updateTarget({ version: 'v0.14.0' }, '0.13.3'), '0.14.0', 'een v ervoor mag');
  assert.equal(updateTarget({ version: '0.13.3' }, '0.13.3'), null, 'zelfde versie');
  assert.equal(updateTarget({ version: '0.13.2' }, '0.13.3'), null, 'een oudere server: niet terug');
  assert.equal(updateTarget({ version: '0.10.0' }, '0.9.12'), '0.10.0', 'als getallen vergeleken, niet als tekst');
  // ook als GitHub een nog nieuwere versie heeft: de app volgt de server
  assert.equal(updateTarget({ version: '0.13.4', latest: { version: '0.15.0' }, update_available: true }, '0.13.3'), '0.13.4');
  for (const bad of [null, undefined, {}, { version: 'nachtelijk' }, { version: 13 }, { version: '1.2' }]) assert.equal(updateTarget(bad, '0.13.3'), null, JSON.stringify(bad));
  assert.equal(updateTarget({ version: '0.13.4' }, '0.0.0-dev'), null, 'een onleesbare eigen versie: niets doen');
});

test('de feed is de release van precies die versie op GitHub', () => {
  assert.equal(feedUrl('0.13.4'), 'https://github.com/WNijhof/tickory/releases/download/v0.13.4');
});

test('stil installeren: nooit tijdens het werken in Tickory, met een venster in beeld pas als je een tijd weg bent', () => {
  assert.equal(installNow({ focused: true, visible: true, idleSeconds: 3600 }), false, 'het venster heeft de focus');
  assert.equal(installNow({ focused: false, visible: true, idleSeconds: IDLE_VISIBLE_S - 1 }), false);
  assert.equal(installNow({ focused: false, visible: true, idleSeconds: IDLE_VISIBLE_S }), true);
  assert.equal(installNow({ focused: false, visible: false, idleSeconds: IDLE_HIDDEN_S - 1 }), false, 'net de sneltoets gebruikt');
  assert.equal(installNow({ focused: false, visible: false, idleSeconds: IDLE_HIDDEN_S }), true, 'alleen in het systeemvak');
  assert.equal(installNow({ focused: false, visible: false, idleSeconds: NaN }), false);
});

test('na de herstart verborgen blijven: alleen met een vers briefje dat dat zegt', () => {
  const now = Date.parse('2026-12-01T10:00:00Z');
  assert.equal(resumeHidden(JSON.stringify({ hidden: true, at: now - 20_000 }), now), true);
  assert.equal(resumeHidden(JSON.stringify({ hidden: false, at: now - 20_000 }), now), false, 'het venster stond in beeld');
  assert.equal(resumeHidden(JSON.stringify({ hidden: true, at: now - RESUME_WINDOW_MS }), now), false, 'te oud');
  assert.equal(resumeHidden(JSON.stringify({ hidden: true, at: now + 60_000 }), now), false, 'uit de toekomst');
  for (const bad of [null, '', 'kapot', '[]', '{"hidden":"ja","at":1}']) assert.equal(resumeHidden(bad, now), false, String(bad));
});
