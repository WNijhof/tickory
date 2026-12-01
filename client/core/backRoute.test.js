// Terug uit Productiviteit en Voltooid (core/backRoute.js): de route onthoudt waar je vandaan kwam, plat en nagekeken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backOf, fromRoute, withFrom } from './backRoute.js';

const today = { type: 'today' };
const project = { type: 'project', id: 'project-boodschap' };

test('waar je vandaan kwam, gaat mee in de route en is het doel van Terug', () => {
  const p = withFrom({ type: 'productivity' }, today);
  assert.deepEqual(p, { type: 'productivity', from: { type: 'today' } });
  assert.deepEqual(backOf(p), today);
  const c = withFrom({ type: 'completed', id: project.id }, project);
  assert.deepEqual(c, { type: 'completed', id: project.id, from: project });
  assert.deepEqual(backOf(c), project);
  // een notitie (met haar eigen `from` als tekst) blijft een geldige route
  const note = { type: 'note', id: 'note-aaaa1111', from: 'archive' };
  assert.deepEqual(backOf(withFrom({ type: 'productivity' }, note)), note);
});

test('geen keten: van Productiviteit naar Voltooid onthoudt alleen Productiviteit', () => {
  const p = withFrom({ type: 'productivity' }, project);
  const c = withFrom({ type: 'completed' }, p);
  assert.deepEqual(c, { type: 'completed', from: { type: 'productivity' } });
  assert.deepEqual(backOf(c), { type: 'productivity' });
  assert.equal(backOf(backOf(c)), null, 'daarna geen Terug meer (het scherm kiest zelf een thuis)');
});

test('op hetzelfde soort scherm blijft het oorspronkelijke `from` staan', () => {
  const c = withFrom({ type: 'completed', id: project.id }, project);
  const other = withFrom({ type: 'completed', id: 'project-werk-0001' }, c);
  assert.deepEqual(backOf(other), project, 'in Voltooid een ander project kiezen: Terug gaat nog naar het project van het begin');
  const all = withFrom({ type: 'completed' }, { type: 'completed' });
  assert.deepEqual(all, { type: 'completed' });
  assert.equal(backOf(all), null);
});

test('wat niet klopt (uit de opslag), is geen Terug', () => {
  for (const r of [null, undefined, {}, { type: 'productivity' }, { type: 'productivity', from: 'today' }, { type: 'productivity', from: { type: '<x>' } },
    { type: 'productivity', from: { type: 42 } }, { type: 'productivity', from: { type: 'productivity' } }]) {
    assert.equal(backOf(r), null, JSON.stringify(r));
  }
  // alleen platte waarden; een te lange tekst of een object valt weg
  assert.deepEqual(fromRoute({ type: 'project', id: 'p1', from: { type: 'today' }, extra: [1], long: 'x'.repeat(201), n: 3, ok: true }), { type: 'project', id: 'p1', n: 3, ok: true });
});
