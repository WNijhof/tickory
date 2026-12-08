// Willekeurige testgevallen voor losse herinneringen op Android (android/.../core/AlertRules.kt): honderden regels met een begin,
// soms een einddatum en overslaan, met de keren zoals shared/alerts.js ze uitrekent. De Kotlin-test (AlertRulesTest) moet precies
// dezelfde keren geven. Naast de met de hand nagerekende gevallen in alert-vectors.json.
//
//   node scripts/alert-vectors.ts        schrijft android/app/src/test/resources/alert-random.json
//
// shared/alerts.test.js controleert dat dat bestand bij de huidige rekenregels hoort.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { alertRepeatCheck, alertTimes, clockMinutes, fromClockMinutes } from '../shared/alerts.js';

export const RANDOM_PATH = fileURLToPath(new URL('../android/app/src/test/resources/alert-random.json', import.meta.url));

export function buildRandomVectors() {
  let seed = 8_122_026;
  // de hoge bits: de lage bits van deze reeks herhalen zich snel
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * k); };
  const pickSome = (from, to, max) => { const s = new Set(); const want = 1 + rnd(max); while (s.size < want) s.add(from + rnd(to - from + 1)); return [...s]; };
  const base = clockMinutes('2025-06-01T00:00');
  const lines = [];
  for (let i = 0; i < 500; i++) {
    const at = fromClockMinutes(base + rnd(900) * 1440 + rnd(24) * 60 + rnd(4) * 15);
    const repeat = [
      null,
      { freq: 'hourly', interval: 1 + rnd(30) },
      { freq: 'hourly', interval: 1 + rnd(12), byweekday: pickSome(1, 7, 4) },
      { freq: 'daily', interval: 1 + rnd(10) },
      { freq: 'weekly', interval: 1 + rnd(4) },
      { freq: 'weekly', interval: 1 + rnd(4), byweekday: pickSome(1, 7, 4) },
      { freq: 'monthly', interval: 1 + rnd(5) },
      { freq: 'monthly', interval: 1 + rnd(3), bymonthday: pickSome(1, 31, 5) },
      { freq: 'monthly', interval: 1 + rnd(3), nth: [1, 2, 3, 4, -1][rnd(5)], byweekday: [1 + rnd(7)] },
      { freq: 'yearly', interval: 1 + rnd(3) },
    ][rnd(10)];
    if (repeat && alertRepeatCheck(repeat) !== null) throw new Error(`ongeldige regel ${JSON.stringify(repeat)}`);
    const alert = repeat ? { at, repeat } : { at };
    if (repeat && rnd(4) === 0) alert.until = fromClockMinutes(clockMinutes(at) + rnd(500) * 1440).slice(0, 10);
    if (rnd(5) === 0) alert.skip_until = fromClockMinutes(clockMinutes(at) + rnd(300) * 1440 + rnd(1440));
    const from = fromClockMinutes(clockMinutes(at) - 3000 + rnd(400) * 1440 + rnd(1440));
    const expect = alertTimes(alert, from, '2200-12-31T23:59', 6);
    lines.push(JSON.stringify({ alert, from, expect }));
  }
  return [
    '{',
    '  "about": "Gemaakt door scripts/alert-vectors.ts (niet met de hand bewerken): de keren vanaf from (hooguit 6) zoals shared/alerts.js ze uitrekent.",',
    '  "cases": [',
    lines.map((l) => `    ${l}`).join(',\n'),
    '  ]',
    '}',
    '',
  ].join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(RANDOM_PATH, buildRandomVectors());
  console.log(`500 regels → ${RANDOM_PATH}`);
}
