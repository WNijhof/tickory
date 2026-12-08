// De sync-engine: voert commando's uit en levert de delta sinds een token.
//
// Eén verzoek = één transactie. Elk commando draait in een eigen savepoint: een mislukt commando laat niets achter
// en breekt de rest niet af. Elk commando-uuid wordt per gebruiker hooguit één keer uitgevoerd (idempotent), zodat
// een client na een verbroken verbinding veilig kan herhalen.
//
// sync_token = "<epoch>-<rev>": de epoch van de database en het hoogste versienummer (rev) dat de client kent. Elke wijziging krijgt
// een hoger rev; een delta is alles met rev > token dat de gebruiker mag zien. Een andere epoch (een andere of teruggezette database)
// of een token van vóór de epoch (alleen een getal) geeft een volledige sync. Verwijderingen blijven als rijen met is_deleted=true bestaan, zodat
// ze in de delta meekomen.
//
// Persoonlijk in een gedeeld project (projectPrefs.ts): favoriet, ingeklapt, weergave en volgorde van een lid dat geen eigenaar is,
// staan in project_prefs en worden bij het verzenden over het project heen gelegd.
//
// Wie wat ziet (zie `visibility`):
//   - projecten, secties, taken, opmerkingen en leden: wie lid is van het project;
//   - labels, filters, plaatsen, sjablonen en herinneringen: de eigenaar (labels ook op taken in projecten waar je lid van bent: lezen mag, wijzigen niet);
//   - meldingen bij samenwerken (notify.ts): de ontvanger, en alleen zolang die de taak of het project nog ziet.
// Verandert wat iemand mag zien (lid worden, verwijderd worden, een taak die naar een project van anderen verhuist), dan
// krijgt die persoon dat in de delta mee: alle inhoud van een nieuw project, of een verwijdering van wat verdween.

import type { DatabaseSync } from 'node:sqlite';
import { ENTITIES, ENTITY_LIST, ID_RE, INBOX_ID, isInboxId, RESOURCE_NAMES, toApi, validateValue } from './schema.ts';
import type { Col, Entity, EntityName } from './schema.ts';
import { keyAfter, isValidKey } from '../shared/orderKey.js';
import { isValidDate, nextDue, nextOccurrence } from '../shared/recurrence.js';
import { epochToFloating } from '../shared/reminders.js';
import { generalOf } from '../shared/general.js';
import { deepNormalize, nameKey } from '../shared/text.js';
import { templateStats } from '../shared/template.js';
import { bumpRev, chunked, currentRev, epochOf, fail, getRow, has, insertRow, mark, newId, placeholders, SyncError, updateRow } from './rows.ts';
import type { Ctx, Row } from './rows.ts';
import { ensureSettings, getUserById, getUserByName, peersOf, publicMe } from './users.ts';
import { LIMITS } from './limits.ts';
import { restoreHandlers } from './restore.ts';
import * as notify from './notify.ts';
import * as activity from './activity.ts';
import { beforeNoteUpdate, forgetNoteRevisions, restoreChanges } from './noteHistory.ts';
import { EDITOR_FIELDS, NOTES_I_SEE, NOTES_SHARED_WITH, canEditNote, noteRole } from './noteAccess.ts';
import { canEditRole, DEFAULT_SHARE_ROLE, shareRoleProblem } from '../shared/roles.js';
import { changedTaskFields } from '../shared/activity.js';
import { forgetPrefs, personalize, prefsOf, PREFS_CHANGED, savePrefs, splitPersonal } from './projectPrefs.ts';

export { currentRev, newId, SyncError, INBOX_ID };

/** Het sync-token bij een versienummer: de epoch van de database en het nummer. */
export const tokenFor = (db: DatabaseSync, rev: number = currentRev(db)): string => `${epochOf(db)}-${rev}`;

/**
 * Wat de client kent volgens zijn token: `null` als hij opnieuw moet beginnen ("*", een andere epoch, of een token van vóór de
 * epoch), anders het versienummer.
 */
export function sinceOf(db: DatabaseSync, token: string): number | null {
  if (token === '*') return null;
  const m = /^([0-9a-f]{1,32})-(\d{1,15})$/.exec(token);
  if (!m || m[1] !== epochOf(db)) return null;
  return Number(m[2]);
}

type Recurrence = { freq: 'daily' | 'weekly' | 'monthly' | 'yearly'; interval?: number; byweekday?: number[]; bymonthday?: number };
type Args = Record<string, unknown>;

// ---------- wie mag wat zien ----------

const MY_PROJECTS = 'SELECT project_id FROM project_members WHERE user_id = ? AND is_deleted = 0';

type Role = 'owner' | 'member' | 'viewer';
const roleOf = (db: DatabaseSync, userId: string, projectId: unknown): Role | null => {
  if (typeof projectId !== 'string') return null;
  const r = db.prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ? AND is_deleted = 0').get(projectId, userId) as Row | undefined;
  return (r?.role as Role | undefined) ?? null;
};
const isMember = (db: DatabaseSync, userId: string, projectId: unknown): boolean => roleOf(db, userId, projectId) !== null;

/** Een label is zichtbaar voor de eigenaar en voor wie het op een taak in een eigen project ziet staan. */
function labelVisible(db: DatabaseSync, userId: string, row: Row): boolean {
  if (row.owner_id === userId) return true;
  return db
    .prepare(`SELECT 1 FROM tasks t, json_each(t.labels) j WHERE j.value = ? AND t.is_deleted = 0 AND t.project_id IN (${MY_PROJECTS}) LIMIT 1`)
    .get(row.id as string, userId) !== undefined;
}

function canSee(db: DatabaseSync, userId: string, name: EntityName, row: Row): boolean {
  switch (name) {
    case 'project': return isMember(db, userId, row.id);
    case 'section': case 'task': case 'member': return isMember(db, userId, row.project_id);
    case 'comment': case 'attachment': {
      if (row.task_id) {
        const t = db.prepare('SELECT project_id FROM tasks WHERE id = ?').get(row.task_id as string) as Row | undefined;
        return t !== undefined && isMember(db, userId, t.project_id);
      }
      return isMember(db, userId, row.project_id);
    }
    case 'label': return labelVisible(db, userId, row);
    case 'filter': case 'settings': case 'place': case 'template': case 'alert': return row.owner_id === userId;
    // een notitie: de eigenaar, en wie haar gedeeld kreeg; een foto of geluid: wie de notitie ziet
    case 'note': return noteRole(db, userId, row.id) !== null || (row.owner_id === userId && row.is_deleted === 1);
    case 'note_file': return noteRole(db, userId, row.note_id) !== null;
    case 'note_share': return row.owner_id === userId || row.user_id === userId;
    case 'reminder': {
      if (row.owner_id !== userId) return false;
      const t = db.prepare('SELECT project_id FROM tasks WHERE id = ?').get(row.task_id as string) as Row | undefined;
      return t !== undefined && isMember(db, userId, t.project_id);
    }
    case 'notification': {
      if (row.owner_id !== userId) return false;
      if (row.note_id) return noteRole(db, userId, row.note_id as string) !== null;
      if (!row.task_id) return isMember(db, userId, row.project_id);
      const t = db.prepare('SELECT project_id FROM tasks WHERE id = ?').get(row.task_id as string) as Row | undefined;
      return t !== undefined && isMember(db, userId, t.project_id);
    }
  }
}

/** Zoals getRow, maar alleen als het bestaat, niet verwijderd is en de gebruiker het mag zien. Anders "bestaat niet". */
function requireLive(ctx: Ctx, name: EntityName, id: unknown, what: string): Row {
  if (typeof id !== 'string' || !ID_RE.test(id)) fail('INVALID_ARG', `${what}: ongeldig id`);
  const row = getRow(ctx.db, ENTITIES[name], id);
  if (!row || row.is_deleted === 1 || !canSee(ctx.db, ctx.userId, name, row)) fail('NOT_FOUND', `${what}: ${name} bestaat niet`);
  return row;
}

/** Wijzigen of verwijderen mag niet altijd als je iets mag zien: een label van een ander lees je alleen. */
function requireMayWrite(ctx: Ctx, e: Entity, row: Row): void {
  switch (e.name) {
    case 'label': case 'filter':
      if (row.owner_id !== ctx.userId) fail('FORBIDDEN', e.name === 'label' ? 'dit label is van iemand anders; je kunt het alleen lezen' : 'dit filter is van iemand anders');
      break;
    case 'comment':
      if (row.author_id !== null && row.author_id !== ctx.userId) fail('FORBIDDEN', 'je kunt alleen je eigen opmerkingen wijzigen of verwijderen');
      break;
    case 'note':
      // een gedeelde notitie: een bewerker wijzigt titel en tekst (zie updateEntity); verwijderen alleen de eigenaar
      if (!canEditNote(noteRole(ctx.db, ctx.userId, row.id))) fail('FORBIDDEN', 'je kunt deze notitie alleen lezen');
      break;
    case 'note_file': {
      // een foto of geluid weghalen: de eigenaar van de notitie, of wie het toevoegde als die nog mag bewerken
      const role = noteRole(ctx.db, ctx.userId, row.note_id);
      if (role !== 'owner' && !(role === 'editor' && row.owner_id === ctx.userId)) fail('FORBIDDEN', 'alleen de eigenaar van de notitie of wie het toevoegde kan dit weghalen');
      break;
    }
    case 'note_share':
      // de rol wijzigen alleen de eigenaar; weghalen ook de ander zelf ("uit mijn notities")
      if (row.owner_id !== ctx.userId && row.user_id !== ctx.userId) fail('FORBIDDEN', 'dit is niet jouw deling');
      break;
    case 'attachment': {
      // verwijderen mag de maker, en de eigenaar van het project (die ruimt zo op wat anderen erin zetten)
      if (row.creator_id === ctx.userId) break;
      const projectId = row.task_id ? projectOfTask(ctx.db, row.task_id) : row.project_id;
      if (!projectId || roleOf(ctx.db, ctx.userId, projectId) !== 'owner') fail('FORBIDDEN', 'alleen de maker of de eigenaar van het project kan een bijlage verwijderen');
      break;
    }
    default:
      break;
  }
}

function requireOwner(ctx: Ctx, projectId: string, what: string): void {
  if (roleOf(ctx.db, ctx.userId, projectId) !== 'owner') fail('FORBIDDEN', what);
}

/**
 * Wijzigen in een project (taken, secties, bijlagen, het project zelf, een subproject eronder) mag de eigenaar en wie kan
 * bewerken; een lezer (`viewer`) niet. Opmerkingen en eigen herinneringen vallen hier niet onder. Wie het project niet ziet, is
 * vóór deze controle al op NOT_FOUND gestuit (requireLive).
 */
function requireEditor(ctx: Ctx, projectId: unknown): void {
  if (!canEditRole(roleOf(ctx.db, ctx.userId, projectId))) fail('FORBIDDEN', 'je kunt dit project alleen lezen');
}

const projectOfTask = (db: DatabaseSync, taskId: unknown): string | null =>
  ((db.prepare('SELECT project_id FROM tasks WHERE id = ?').get(taskId as string) as Row | undefined)?.project_id as string | undefined) ?? null;

/** Het project waarvan de inhoud verandert als deze rij wordt gewijzigd of verwijderd; null voor wat ook een lezer mag (opmerkingen, herinneringen) of wat van één persoon is. */
function editedProject(db: DatabaseSync, name: EntityName, row: Row): string | null {
  switch (name) {
    case 'project': return row.id as string;
    case 'section': case 'task': return row.project_id as string;
    case 'attachment': return row.task_id ? projectOfTask(db, row.task_id) : ((row.project_id as string | null) ?? null);
    default: return null;
  }
}

// ---------- rijen lezen en schrijven ----------

/** Valideert de meegestuurde argumenten en geeft de te bewaren kolomwaarden terug. */
function collect(ctx: Ctx, e: Entity, args: Args, mode: 'add' | 'update'): Row {
  const allowed = new Set(['id', ...e.cols.map((c) => c.name)]);
  for (const k of Object.keys(args)) if (!allowed.has(k)) fail('UNKNOWN_ARG', `onbekend argument "${k}"`);
  const out: Row = {};
  for (const c of e.cols) {
    const given = has(args, c.name);
    if (given && c.serverManaged) fail('READONLY', `"${c.name}" wordt door de server beheerd`);
    if (given && mode === 'update' && c.immutable) fail('IMMUTABLE', `"${c.name}" kan hiermee niet worden gewijzigd`);
    if (given) {
      // Alle tekst in NFC: een ontleed getypte "é" (e + los accent) wordt dezelfde "é" als elke andere (zie shared/text.js).
      let v: unknown;
      try {
        v = deepNormalize(args[c.name]);
      } catch (error) {
        if (error instanceof RangeError) fail('INVALID_ARG', `${e.name}.${c.name}: te diep genest`);
        throw error;
      }
      const err = validateValue(c, v);
      if (err) fail('INVALID_ARG', `${e.name}.${c.name}: ${err}`);
      if (c.ref && v !== null) requireLive(ctx, c.ref, v, `${e.name}.${c.name}`);
      out[c.name] = v;
    } else if (mode === 'add') {
      if (c.required) fail('MISSING_ARG', `${e.name}.${c.name} is verplicht`);
      if (c.stamp) out[c.name] = ctx.userId;
      else if (c.default !== undefined) out[c.name] = c.default;
    }
  }
  return out;
}

function scope(ctx: Ctx, e: Entity, v: Row): { where: string; params: (string | null)[] } {
  switch (e.name) {
    case 'project': return { where: `parent_id IS ? AND id IN (${MY_PROJECTS})`, params: [(v.parent_id as string | null) ?? null, ctx.userId] };
    case 'section': return { where: 'project_id = ?', params: [v.project_id as string] };
    case 'task':
      return {
        where: 'project_id = ? AND section_id IS ? AND parent_id IS ?',
        params: [v.project_id as string, (v.section_id as string | null) ?? null, (v.parent_id as string | null) ?? null],
      };
    case 'label': case 'filter': return { where: 'owner_id = ?', params: [ctx.userId] };
    default: return { where: '1 = 1', params: [] };
  }
}

/** Een sleutel die achter de laatste broer/zus in dezelfde lijst komt. */
function nextKey(ctx: Ctx, e: Entity, v: Row): string {
  const s = scope(ctx, e, v);
  const r = ctx.db.prepare(`SELECT MAX(order_key) AS k FROM ${e.table} WHERE is_deleted = 0 AND ${s.where}`).get(...s.params) as Row;
  return keyAfter((r.k as string | null) ?? null);
}

// ---------- afspraken per entiteit (cross-field controles) ----------

function descendantIds(db: DatabaseSync, rootIds: string[]): string[] {
  const all = new Set<string>();
  const roots = new Set(rootIds);
  let frontier = rootIds;
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const part of chunked(frontier)) {
      const kids = db.prepare(`SELECT id FROM tasks WHERE is_deleted = 0 AND parent_id IN (${placeholders(part.length)})`).all(...part) as Row[];
      for (const k of kids) {
        const id = k.id as string;
        if (all.has(id) || roots.has(id)) continue;
        all.add(id);
        next.push(id);
      }
    }
    frontier = next;
  }
  return [...all];
}

/** Het project en al zijn subprojecten (alle niveaus), de wortel eerst. */
function projectTree(db: DatabaseSync, rootId: string): string[] {
  const projects = [rootId];
  for (let i = 0; i < projects.length; i++) {
    const kids = db.prepare('SELECT id FROM projects WHERE is_deleted = 0 AND parent_id = ?').all(projects[i]) as Row[];
    for (const k of kids) if (!projects.includes(k.id as string)) projects.push(k.id as string);
  }
  return projects;
}

/** `v` is in API-vorm (booleans, JSON uitgepakt). `given` zijn de kolommen die de client in dit commando meestuurde. */
function verify(ctx: Ctx, e: Entity, id: string, v: Row, mode: 'add' | 'update', given: Row): void {
  const db = ctx.db;
  switch (e.name) {
    case 'project': {
      if (isInboxId(id) && (v.parent_id !== null || v.is_archived === true)) fail('CONFLICT', 'de Inbox kan niet worden verplaatst of gearchiveerd');
      if (v.parent_id && isInboxId(v.parent_id)) fail('CONFLICT', 'de Inbox kan geen subprojecten hebben');
      let p = v.parent_id as string | null;
      for (let i = 0; p && i < 1000; i++) {
        if (p === id) fail('CYCLE', 'een project kan niet in zichzelf of een eigen subproject staan');
        p = (getRow(db, ENTITIES.project, p)?.parent_id as string | null) ?? null;
      }
      break;
    }
    case 'template': {
      // het aantal taken per sjabloon (de rest van de inhoud is al gecontroleerd in shared/template.js)
      const tasks = templateStats(v.content as Parameters<typeof templateStats>[0]).tasks;
      if (tasks > LIMITS.tasksPerTemplate) fail('LIMIT_REACHED', `taken per sjabloon: de grens van ${LIMITS.tasksPerTemplate} is bereikt`);
      break;
    }
    case 'note': {
      // alleen je eigen labels: een label van iemand anders dat je ziet via een gedeelde taak, hoort niet bij een privénotitie
      for (const l of has(given, 'labels') ? (given.labels as string[]) ?? [] : []) {
        if (requireLive(ctx, 'label', l, 'note.labels').owner_id !== ctx.userId) fail('INVALID_ARG', 'note.labels: je kunt alleen je eigen labels gebruiken');
      }
      break;
    }
    case 'alert': {
      // zoals bij een notitie: alleen je eigen labels
      for (const l of has(given, 'labels') ? (given.labels as string[]) ?? [] : []) {
        if (requireLive(ctx, 'label', l, 'alert.labels').owner_id !== ctx.userId) fail('INVALID_ARG', 'alert.labels: je kunt alleen je eigen labels gebruiken');
      }
      break;
    }
    case 'label': {
      // Vergelijken in JavaScript, niet met SQLite's lower(): dat kent alleen ASCII, dus "Café" en "CAFÉ" waren twee labels.
      // Alleen onder je eigen labels: een ander mag best dezelfde naam gebruiken.
      const key = nameKey(v.name as string);
      const others = db.prepare('SELECT name FROM labels WHERE is_deleted = 0 AND owner_id = ? AND id <> ?').all(ctx.userId, id) as Row[];
      if (others.some((o) => nameKey(o.name as string) === key)) fail('DUPLICATE', 'er bestaat al een label met deze naam');
      break;
    }
    case 'task': {
      for (const l of (v.labels as string[]) ?? []) requireLive(ctx, 'label', l, 'task.labels');
      if (v.assignee_id && has(given, 'assignee_id')) {
        const role = roleOf(db, v.assignee_id as string, v.project_id);
        if (role === null) fail('INVALID_ARG', 'de toegewezen persoon is geen lid van dit project');
        if (!canEditRole(role)) fail('INVALID_ARG', 'de toegewezen persoon kan dit project alleen lezen');
      }
      if (mode === 'add') {
        const sectionId = v.section_id as string | null;
        const parentId = v.parent_id as string | null;
        if (parentId) {
          const parent = requireLive(ctx, 'task', parentId, 'task.parent_id');
          if (parent.project_id !== v.project_id) fail('CONFLICT', 'een subtaak hoort in hetzelfde project als de bovenliggende taak');
          if (sectionId && sectionId !== parent.section_id) fail('CONFLICT', 'een subtaak volgt de sectie van de bovenliggende taak');
          v.section_id = parent.section_id ?? null;
        } else if (sectionId) {
          const s = requireLive(ctx, 'section', sectionId, 'task.section_id');
          if (s.project_id !== v.project_id) fail('CONFLICT', 'de sectie hoort bij een ander project');
        }
      }
      break;
    }
    case 'comment':
      if ((v.task_id === null) === (v.project_id === null)) fail('INVALID_ARG', 'geef precies één van task_id of project_id');
      // vermeld kan alleen wie het project ziet; een ander wordt weggelaten (zie notify.onlyMembers)
      if (has(given, 'mentions')) given.mentions = notify.onlyMembers(db, notify.commentProject(db, v), given.mentions as string[]);
      break;
    case 'attachment': {
      // bij een taak, of bij een opmerking op een project (dan met comment_id): precies één van task_id en project_id
      const onProject = v.project_id !== null && v.project_id !== undefined;
      if (onProject === (v.task_id !== null && v.task_id !== undefined)) fail('INVALID_ARG', 'geef precies één van task_id of project_id');
      if (onProject && !v.comment_id) fail('INVALID_ARG', 'een bijlage bij een project hoort bij een opmerking (comment_id)');
      // bij een opmerking: die hoort bij dezelfde taak of hetzelfde project
      if (v.comment_id) {
        const c = requireLive(ctx, 'comment', v.comment_id, 'attachment.comment_id');
        if (onProject ? c.project_id !== v.project_id : c.task_id !== v.task_id) fail('CONFLICT', onProject ? 'de opmerking hoort bij een ander project' : 'de opmerking hoort bij een andere taak');
        // alleen onder je eigen opmerking: anders staat jouw bestand onder de naam van een ander, en gaat het mee als die zijn
        // opmerking verwijdert
        if (c.author_id && c.author_id !== ctx.userId) fail('FORBIDDEN', 'een bijlage kan alleen bij je eigen opmerking');
      }
      // Het bestand moet eerst zijn geüpload, door deze gebruiker, bij deze taak (of dit project), en nog bij geen enkele bijlage
      // horen. Wat de client over grootte, type en inhoud opgeeft, moet kloppen met wat de server bij de upload zelf zag.
      const f = db.prepare('SELECT user_id, task_id, project_id, size, sha256, mime, linked FROM attachment_files WHERE id = ?').get(id) as Row | undefined;
      const sameTarget = f && (onProject ? f.project_id === v.project_id : f.task_id === v.task_id);
      if (!f || f.user_id !== ctx.userId || !sameTarget || f.linked === 1) fail('NOT_FOUND', 'attachment.id: het bestand is niet geüpload (of hoort al bij een bijlage)');
      if (f.size !== v.size || f.sha256 !== v.sha256 || f.mime !== v.mime) fail('CONFLICT', 'grootte, type of controlegetal komt niet overeen met het geüploade bestand');
      db.prepare('UPDATE attachment_files SET linked = 1 WHERE id = ?').run(id);
      break;
    }
    case 'note_file': {
      // Net als bij een bijlage van een taak: eerst geüpload door deze gebruiker, bij deze notitie, nog niet gekoppeld, en
      // grootte, type en controlegetal zoals de server ze zag. De notitie zelf is al gecontroleerd (ref: alleen je eigen).
      if (!canEditNote(noteRole(db, ctx.userId, v.note_id))) fail('FORBIDDEN', 'je kunt deze notitie alleen lezen');
      const f = db.prepare('SELECT user_id, note_id, size, sha256, mime, linked FROM attachment_files WHERE id = ?').get(id) as Row | undefined;
      if (!f || f.user_id !== ctx.userId || f.note_id !== v.note_id || f.linked === 1) fail('NOT_FOUND', 'note_file.id: het bestand is niet geüpload (of hoort al ergens bij)');
      if (f.size !== v.size || f.sha256 !== v.sha256 || f.mime !== v.mime) fail('CONFLICT', 'grootte, type of controlegetal komt niet overeen met het geüploade bestand');
      db.prepare('UPDATE attachment_files SET linked = 1 WHERE id = ?').run(id);
      break;
    }
    case 'reminder': {
      const due = v.due as { date: string } | null;
      if (v.type === 'location') {
        if (!v.place_id) fail('INVALID_ARG', 'een locatieherinnering heeft place_id nodig');
        if (!v.trigger) fail('INVALID_ARG', 'een locatieherinnering heeft trigger nodig (enter of leave)');
        if (due) fail('INVALID_ARG', 'een locatieherinnering heeft geen due');
        if (v.minute_offset !== null && v.minute_offset !== undefined) fail('INVALID_ARG', 'een locatieherinnering heeft geen minute_offset');
        break;
      }
      if (v.place_id || v.trigger) fail('INVALID_ARG', 'place_id en trigger horen alleen bij een locatieherinnering');
      if (v.type === 'relative') {
        if (v.minute_offset === null || v.minute_offset === undefined) fail('INVALID_ARG', 'een relatieve herinnering heeft minute_offset nodig');
        if (due) fail('INVALID_ARG', 'een relatieve herinnering heeft geen due');
      } else {
        if (!due || !due.date.includes('T')) fail('INVALID_ARG', 'een absolute herinnering heeft een due met tijdstip nodig');
        if (v.minute_offset !== null && v.minute_offset !== undefined) fail('INVALID_ARG', 'een absolute herinnering heeft geen minute_offset');
      }
      break;
    }
    default:
      break;
  }
}

// ---------- generieke commando's ----------

/**
 * Een nieuw project: de maker wordt eigenaar. Een subproject krijgt dezelfde leden en rollen als het bovenliggende
 * project, en de maker is daar altijd eigenaar van (ook als hij in het bovenliggende project gewoon lid is).
 */
function addMembersForNewProject(ctx: Ctx, projectId: string, parentId: string | null): void {
  const members = new Map<string, string>();
  if (parentId) {
    const rows = ctx.db.prepare('SELECT user_id, role FROM project_members WHERE project_id = ? AND is_deleted = 0').all(parentId) as { user_id: string; role: string }[];
    for (const r of rows) members.set(r.user_id, r.role);
  }
  members.set(ctx.userId, 'owner');
  for (const [user_id, role] of members) insertRow(ctx, ENTITIES.member, newId(), { project_id: projectId, user_id, role });
}

/**
 * Controleert een grens uit limits.ts en telt de nieuwe rij alvast mee. Het aantal wordt per verzoek één keer uit de database
 * gehaald (`count`) en daarna bijgehouden, zodat honderd toevoegingen in één verzoek niet honderd keer tellen.
 */
function quota(ctx: Ctx, key: string, limit: number, what: string, count: () => number): void {
  ctx.counts ??= new Map();
  const have = ctx.counts.get(key) ?? count();
  if (have >= limit) fail('LIMIT_REACHED', `${what}: de grens van ${limit} is bereikt`);
  ctx.counts.set(key, have + 1);
}
const countOf = (db: DatabaseSync, sql: string, ...params: string[]): number => Number((db.prepare(sql).get(...params) as Row).n);

/** De grenzen voor een nieuwe rij (zie limits.ts). `v` is de rij zoals hij bewaard gaat worden. */
function checkLimits(ctx: Ctx, e: Entity, v: Row): void {
  const db = ctx.db;
  switch (e.name) {
    case 'project':
      quota(ctx, `projects:${ctx.userId}`, LIMITS.projectsPerUser, 'projecten per gebruiker', () => countOf(db, "SELECT COUNT(*) AS n FROM project_members WHERE user_id = ? AND role = 'owner' AND is_deleted = 0", ctx.userId));
      break;
    case 'section':
      quota(ctx, `sections:${v.project_id}`, LIMITS.sectionsPerProject, 'secties per project', () => countOf(db, 'SELECT COUNT(*) AS n FROM sections WHERE project_id = ? AND is_deleted = 0', v.project_id as string));
      break;
    case 'task':
      quota(ctx, `tasks:p:${v.project_id}`, LIMITS.tasksPerProject, 'taken per project', () => countOf(db, 'SELECT COUNT(*) AS n FROM tasks WHERE project_id = ? AND is_deleted = 0', v.project_id as string));
      quota(ctx, `tasks:u:${ctx.userId}`, LIMITS.tasksPerUser, 'taken per gebruiker', () => countOf(db, 'SELECT COUNT(*) AS n FROM tasks WHERE creator_id = ? AND is_deleted = 0', ctx.userId));
      break;
    case 'label':
      quota(ctx, `labels:${ctx.userId}`, LIMITS.labelsPerUser, 'labels per gebruiker', () => countOf(db, 'SELECT COUNT(*) AS n FROM labels WHERE owner_id = ? AND is_deleted = 0', ctx.userId));
      break;
    case 'filter':
      quota(ctx, `filters:${ctx.userId}`, LIMITS.filtersPerUser, 'filters per gebruiker', () => countOf(db, 'SELECT COUNT(*) AS n FROM filters WHERE owner_id = ? AND is_deleted = 0', ctx.userId));
      break;
    case 'comment': {
      const byTask = v.task_id !== null && v.task_id !== undefined;
      const parent = (byTask ? v.task_id : v.project_id) as string;
      quota(ctx, `comments:${parent}`, LIMITS.commentsPerParent, 'opmerkingen per taak of project', () => countOf(db, `SELECT COUNT(*) AS n FROM comments WHERE ${byTask ? 'task_id' : 'project_id'} = ? AND is_deleted = 0`, parent));
      break;
    }
    case 'attachment':
      if (v.task_id) quota(ctx, `attachments:${v.task_id}`, LIMITS.attachmentsPerTask, 'bijlagen per taak', () => countOf(db, 'SELECT COUNT(*) AS n FROM attachments WHERE task_id = ? AND is_deleted = 0', v.task_id as string));
      else quota(ctx, `attachments-project:${v.project_id}`, LIMITS.attachmentsPerTask, 'bijlagen bij opmerkingen op een project', () => countOf(db, 'SELECT COUNT(*) AS n FROM attachments WHERE project_id = ? AND is_deleted = 0', v.project_id as string));
      break;
    case 'reminder':
      quota(ctx, `reminders:t:${ctx.userId}:${v.task_id}`, LIMITS.remindersPerTask, 'herinneringen per taak', () => countOf(db, 'SELECT COUNT(*) AS n FROM reminders WHERE task_id = ? AND owner_id = ? AND is_deleted = 0', v.task_id as string, ctx.userId));
      quota(ctx, `reminders:u:${ctx.userId}`, LIMITS.remindersPerUser, 'herinneringen per gebruiker', () => countOf(db, 'SELECT COUNT(*) AS n FROM reminders WHERE owner_id = ? AND is_deleted = 0', ctx.userId));
      break;
    case 'template':
      quota(ctx, `templates:${ctx.userId}`, LIMITS.templatesPerUser, 'sjablonen per gebruiker', () => countOf(db, 'SELECT COUNT(*) AS n FROM templates WHERE owner_id = ? AND is_deleted = 0', ctx.userId));
      break;
    case 'note':
      quota(ctx, `notes:${ctx.userId}`, LIMITS.notesPerUser, 'notities per gebruiker', () => countOf(db, 'SELECT COUNT(*) AS n FROM notes WHERE owner_id = ? AND is_deleted = 0', ctx.userId));
      break;
    case 'note_file':
      quota(ctx, `note_files:${v.note_id}`, LIMITS.filesPerNote, 'bestanden per notitie', () => countOf(db, 'SELECT COUNT(*) AS n FROM note_files WHERE note_id = ? AND is_deleted = 0', v.note_id as string));
      break;
    case 'alert':
      quota(ctx, `alerts:${ctx.userId}`, LIMITS.alertsPerUser, 'herinneringen per gebruiker', () => countOf(db, 'SELECT COUNT(*) AS n FROM alerts WHERE owner_id = ? AND is_deleted = 0', ctx.userId));
      break;
    case 'place':
      quota(ctx, `places:${ctx.userId}`, LIMITS.placesPerUser, 'plaatsen per gebruiker', () => countOf(db, 'SELECT COUNT(*) AS n FROM places WHERE owner_id = ? AND is_deleted = 0', ctx.userId));
      break;
    default:
      break;
  }
}

function addEntity(ctx: Ctx, e: Entity, args: Args): void {
  const id = args.id === undefined ? newId() : args.id;
  if (typeof id !== 'string' || !ID_RE.test(id)) fail('INVALID_ARG', 'id moet 8-40 tekens uit [A-Za-z0-9_-] zijn');
  if (e.name === 'project' && isInboxId(id)) fail('INVALID_ARG', 'ids die met "inbox-" beginnen zijn gereserveerd');
  if (getRow(ctx.db, e, id)) fail('ID_EXISTS', `${e.name} met dit id bestaat al`);
  const v = collect(ctx, e, args, 'add');
  // een nieuw project onder een ander project hoort bij dat project; een sectie, taak of bijlage bij het hare
  const edited = e.name === 'project' ? ((v.parent_id as string | null) ?? null) : editedProject(ctx.db, e.name, v);
  if (edited !== null) requireEditor(ctx, edited);
  verify(ctx, e, id, v, 'add', v);
  checkLimits(ctx, e, v);
  const oc = e.cols.find((c) => c.orderKey);
  if (oc && v[oc.name] === undefined) v[oc.name] = nextKey(ctx, e, v);
  insertRow(ctx, e, id, v);
  if (e.name === 'project') addMembersForNewProject(ctx, id, (v.parent_id as string | null) ?? null);
  if (e.name === 'task' && v.assignee_id) notify.taskAssigned(ctx, id, v.assignee_id);
  if (e.name === 'comment') notify.commentAdded(ctx, { id, task_id: (v.task_id as string | null) ?? null, project_id: (v.project_id as string | null) ?? null, mentions: (v.mentions as string[]) ?? [] });
  logAdded(ctx, e.name, id, v);
}

// ---------- het activiteitenlogboek (activity.ts) ----------

const taskTitle = (db: DatabaseSync, taskId: unknown): string | null =>
  ((db.prepare('SELECT content FROM tasks WHERE id = ?').get(taskId as string) as Row | undefined)?.content as string | undefined) ?? null;

function logAdded(ctx: Ctx, name: EntityName, id: string, v: Row): void {
  switch (name) {
    case 'project': activity.record(ctx, id, 'project_created', { title: v.name }); break;
    case 'section': activity.record(ctx, v.project_id as string, 'section_added', { section_id: id, title: v.name }); break;
    case 'task': activity.record(ctx, v.project_id as string, 'task_added', { task_id: id, title: v.content }); break;
    case 'comment': {
      const project = notify.commentProject(ctx.db, v);
      if (project) activity.record(ctx, project, 'comment_added', { comment_id: id, task_id: (v.task_id as string | null) ?? null, title: v.task_id ? taskTitle(ctx.db, v.task_id) : null });
      break;
    }
    case 'attachment': {
      const project = v.task_id ? projectOfTask(ctx.db, v.task_id) : ((v.project_id as string | null) ?? null);
      if (project) activity.record(ctx, project, 'attachment_added', { attachment_id: id, task_id: (v.task_id as string | null) ?? null, title: v.name });
      break;
    }
    default: break;
  }
}

function logUpdated(ctx: Ctx, e: Entity, row: Row, changes: Row): void {
  switch (e.name) {
    case 'project':
      if (has(changes, 'name') && changes.name !== row.name) activity.record(ctx, row.id as string, 'project_renamed', { title: changes.name, extra: { from: row.name } });
      if (has(changes, 'is_archived') && Boolean(changes.is_archived) !== (row.is_archived === 1)) {
        activity.record(ctx, row.id as string, changes.is_archived ? 'project_archived' : 'project_unarchived', { title: has(changes, 'name') ? changes.name : row.name });
      }
      break;
    case 'section':
      if (has(changes, 'name') && changes.name !== row.name) activity.record(ctx, row.project_id as string, 'section_renamed', { section_id: row.id as string, title: changes.name, extra: { from: row.name } });
      break;
    case 'task': {
      const fields = changedTaskFields(toApi(e, row), changes);
      if (fields.length === 0) break;
      activity.record(ctx, row.project_id as string, 'task_updated', {
        task_id: row.id as string, title: has(changes, 'content') ? changes.content : row.content,
        extra: { fields, ...(fields.includes('assignee_id') ? { assignee_id: changes.assignee_id ?? null } : {}) },
      });
      break;
    }
    default: break;
  }
}

function updateEntity(ctx: Ctx, e: Entity, args: Args): void {
  const row = requireLive(ctx, e.name, args.id, `${e.name}.id`);
  requireMayWrite(ctx, e, row);
  const edited = editedProject(ctx.db, e.name, row);
  let changes: Row;
  if (e.name === 'project' && roleOf(ctx.db, ctx.userId, row.id) !== 'owner') {
    // Een lid dat geen eigenaar is (ook een lezer): favoriet, ingeklapt, weergave en volgorde zijn van hemzelf (projectPrefs.ts).
    // Wat hetzelfde blijft van de rest (de client stuurt soms de huidige ouder mee), telt niet als wijziging van het project.
    const { personal, shared } = splitPersonal(collect(ctx, e, args, 'update'));
    if (Object.keys(personal).length > 0) {
      const current = toApi(e, row);
      for (const k of Object.keys(shared)) if (JSON.stringify(shared[k]) === JSON.stringify(current[k] ?? null)) delete shared[k];
      if (has(personal, 'order_key') && !isValidKey(personal.order_key as string)) fail('INVALID_ARG', 'project.order_key: ongeldige volgordesleutel');
      savePrefs(ctx, row.id as string, personal);
      if (Object.keys(shared).length === 0) return;
    }
    requireEditor(ctx, edited);
    changes = shared;
  } else {
    if (edited !== null) requireEditor(ctx, edited);
    changes = collect(ctx, e, args, 'update');
  }
  if (e.name === 'note' && row.owner_id !== ctx.userId) {
    for (const k of Object.keys(changes)) if (!EDITOR_FIELDS.includes(k)) fail('FORBIDDEN', `alleen de eigenaar kan "${k}" van deze notitie wijzigen`);
  }
  if (e.name === 'note_share' && row.owner_id !== ctx.userId) fail('FORBIDDEN', 'alleen de eigenaar kan de rol wijzigen');
  if (e.name === 'project' && has(changes, 'parent_id') && changes.parent_id !== row.parent_id) {
    requireOwner(ctx, row.id as string, 'alleen de eigenaar kan een project verplaatsen');
    if (changes.parent_id !== null) requireEditor(ctx, changes.parent_id); // niet onder een project dat je alleen leest
  }
  verify(ctx, e, row.id as string, { ...toApi(e, row), ...changes }, 'update', changes);
  if (e.name === 'note') beforeNoteUpdate(ctx, row, changes); // versiegeschiedenis (noteHistory.ts)
  updateRow(ctx, e, row.id as string, changes);
  logUpdated(ctx, e, row, changes);
  if (e.name === 'task' && changes.assignee_id && changes.assignee_id !== row.assignee_id) notify.taskAssigned(ctx, row.id as string, changes.assignee_id);
  if (e.name === 'comment' && has(changes, 'mentions')) notify.commentEdited(ctx, row, JSON.parse((row.mentions as string | null) ?? '[]'), changes.mentions);
}

function onlyId(args: Args): string {
  for (const k of Object.keys(args)) if (k !== 'id') fail('UNKNOWN_ARG', `onbekend argument "${k}"`);
  return args.id as string;
}

function deleteTaskTree(ctx: Ctx, rootIds: string[]): void {
  if (rootIds.length === 0) return;
  const ids = [...rootIds, ...descendantIds(ctx.db, rootIds)];
  for (const part of chunked(ids)) {
    const ph = placeholders(part.length);
    mark(ctx, 'tasks', `id IN (${ph})`, part);
    mark(ctx, 'comments', `task_id IN (${ph})`, part);
    mark(ctx, 'attachments', `task_id IN (${ph})`, part);
    mark(ctx, 'reminders', `task_id IN (${ph})`, part);
  }
  notify.forgetTasks(ctx, ids);
}

/**
 * Verwijdert een project met alles erin. Subprojecten gaan alleen mee als de gebruiker daar ook eigenaar van is:
 * een subproject van iemand anders (bijvoorbeeld een privéproject dat onder dit project is gehangen) blijft bestaan
 * en komt op het hoogste niveau te staan, zodat verwijderen nooit andermans gegevens meeneemt.
 */
function deleteProject(ctx: Ctx, rootId: string): void {
  const projects = [rootId];
  for (let i = 0; i < projects.length; i++) {
    const kids = ctx.db.prepare('SELECT id FROM projects WHERE is_deleted = 0 AND parent_id = ?').all(projects[i]) as Row[];
    for (const k of kids) {
      const kid = k.id as string;
      if (roleOf(ctx.db, ctx.userId, kid) === 'owner') projects.push(kid);
      else updateRow(ctx, ENTITIES.project, kid, { parent_id: null });
    }
  }
  for (const p of projects) {
    const tasks = (ctx.db.prepare('SELECT id FROM tasks WHERE is_deleted = 0 AND project_id = ?').all(p) as Row[]).map((r) => r.id as string);
    deleteTaskTree(ctx, tasks);
    mark(ctx, 'sections', 'project_id = ?', [p]);
    mark(ctx, 'comments', 'project_id = ?', [p]);
    mark(ctx, 'attachments', 'project_id = ?', [p]); // bij opmerkingen op het project
    mark(ctx, 'projects', 'id = ?', [p]);
    mark(ctx, 'project_members', 'project_id = ?', [p]);
    notify.forgetProject(ctx, p);
    activity.forgetProject(ctx, p);
  }
}

function deleteEntity(ctx: Ctx, e: Entity, args: Args): void {
  const id = onlyId(args);
  const row = requireLive(ctx, e.name, id, `${e.name}.id`);
  requireMayWrite(ctx, e, row);
  const edited = editedProject(ctx.db, e.name, row);
  if (edited !== null) requireEditor(ctx, edited);
  switch (e.name) {
    case 'project':
      if (isInboxId(id)) fail('CONFLICT', 'de Inbox kan niet worden verwijderd');
      requireOwner(ctx, id, 'alleen de eigenaar kan een project verwijderen; gebruik "verlaten" om er zelf uit te gaan');
      deleteProject(ctx, id);
      break;
    case 'section': {
      const tasks = (ctx.db.prepare('SELECT id FROM tasks WHERE is_deleted = 0 AND section_id = ?').all(id) as Row[]).map((r) => r.id as string);
      deleteTaskTree(ctx, tasks);
      mark(ctx, 'sections', 'id = ?', [id]);
      activity.record(ctx, row.project_id as string, 'section_deleted', { section_id: id, title: row.name });
      break;
    }
    case 'task':
      deleteTaskTree(ctx, [id]);
      activity.record(ctx, row.project_id as string, 'task_deleted', { task_id: id, title: row.content });
      break;
    case 'note':
      if (row.owner_id !== ctx.userId) fail('FORBIDDEN', 'alleen de eigenaar kan een notitie verwijderen; haal haar weg uit je notities');
      // de foto's en het geluid gaan mee (de bestanden ruimt attachments.ts daarna op), en de delingen
      mark(ctx, 'note_shares', 'note_id = ?', [id]);
      mark(ctx, 'note_files', 'note_id = ?', [id]);
      mark(ctx, 'notes', 'id = ?', [id]);
      forgetNoteRevisions(ctx.db, id);
      notify.forgetNote(ctx, id);
      break;
    case 'note_share':
      mark(ctx, 'note_shares', 'id = ?', [id]);
      notify.forgetNote(ctx, row.note_id as string, row.user_id as string); // de melding "gedeeld" van die ontvanger gaat mee
      break;
    case 'place':
      // een plaats die weg is, laat geen herinneringen achter die nergens meer naar verwijzen
      mark(ctx, 'reminders', 'place_id = ?', [id]);
      mark(ctx, 'places', 'id = ?', [id]);
      break;
    case 'label': {
      mark(ctx, 'labels', 'id = ?', [id]);
      // het label ook van alle taken halen; labels staan als id-lijst op de taak
      const tasks = ctx.db.prepare('SELECT id, labels FROM tasks WHERE is_deleted = 0 AND labels LIKE ?').all(`%${id}%`) as Row[];
      for (const t of tasks) {
        const before = JSON.parse(t.labels as string) as string[];
        const labels = before.filter((l) => l !== id);
        if (labels.length !== before.length) updateRow(ctx, ENTITIES.task, t.id as string, { labels });
      }
      for (const n of ctx.db.prepare('SELECT id, labels FROM notes WHERE is_deleted = 0 AND labels LIKE ?').all(`%${id}%`) as Row[]) {
        const before = JSON.parse(n.labels as string) as string[];
        const labels = before.filter((l) => l !== id);
        if (labels.length !== before.length) updateRow(ctx, ENTITIES.note, n.id as string, { labels });
      }
      for (const a of ctx.db.prepare('SELECT id, labels FROM alerts WHERE is_deleted = 0 AND labels LIKE ?').all(`%${id}%`) as Row[]) {
        const before = JSON.parse(a.labels as string) as string[];
        const labels = before.filter((l) => l !== id);
        if (labels.length !== before.length) updateRow(ctx, ENTITIES.alert, a.id as string, { labels });
      }
      break;
    }
    case 'comment': {
      const project = notify.commentProject(ctx.db, row);
      mark(ctx, 'comments', 'id = ?', [id]);
      mark(ctx, 'attachments', 'comment_id = ?', [id]); // de bijlagen bij de opmerking gaan mee (de bestanden ruimt attachments.ts op)
      notify.forgetComment(ctx, id);
      if (project) activity.record(ctx, project, 'comment_deleted', { comment_id: id, task_id: (row.task_id as string | null) ?? null, title: row.task_id ? taskTitle(ctx.db, row.task_id) : null });
      break;
    }
    case 'attachment':
      mark(ctx, 'attachments', 'id = ?', [id]);
      // de naam van een verwijderde bijlage wordt gewist (zie attachments.ts), dus ook uit het logboek
      ctx.db.prepare('UPDATE activity SET title = NULL WHERE attachment_id = ?').run(id);
      if (edited) activity.record(ctx, edited, 'attachment_deleted', { attachment_id: id, task_id: row.task_id as string });
      break;
    default: mark(ctx, e.table, 'id = ?', [id]);
  }
}

// ---------- taakspecifieke commando's ----------

function taskMove(ctx: Ctx, args: Args): void {
  const allowed = ['id', 'project_id', 'section_id', 'parent_id', 'order_key'];
  for (const k of Object.keys(args)) if (!allowed.includes(k)) fail('UNKNOWN_ARG', `onbekend argument "${k}"`);
  const row = requireLive(ctx, 'task', args.id, 'task.id');
  const id = row.id as string;
  if (!has(args, 'project_id') && !has(args, 'section_id') && !has(args, 'parent_id')) fail('MISSING_ARG', 'geef project_id, section_id of parent_id op');

  requireEditor(ctx, row.project_id);
  const projectChanges = has(args, 'project_id') && args.project_id !== row.project_id;
  if (has(args, 'project_id')) {
    requireLive(ctx, 'project', args.project_id, 'task.project_id');
    requireEditor(ctx, args.project_id);
  }
  const projectId = (has(args, 'project_id') ? args.project_id : row.project_id) as string;
  let parentId = (has(args, 'parent_id') ? args.parent_id : projectChanges ? null : row.parent_id) as string | null;
  let sectionId = (has(args, 'section_id') ? args.section_id : projectChanges ? null : row.section_id) as string | null;

  if (parentId !== null) {
    const parent = requireLive(ctx, 'task', parentId, 'task.parent_id');
    if (parent.project_id !== projectId) fail('CONFLICT', 'de bovenliggende taak staat in een ander project');
    for (let p: Row | undefined = parent, i = 0; p && i < 1000; i++) {
      if (p.id === id) fail('CYCLE', 'een taak kan niet onder zichzelf of een eigen subtaak staan');
      p = p.parent_id ? getRow(ctx.db, ENTITIES.task, p.parent_id as string) : undefined;
    }
    if (has(args, 'section_id') && args.section_id !== (parent.section_id ?? null)) fail('CONFLICT', 'een subtaak volgt de sectie van de bovenliggende taak');
    sectionId = (parent.section_id as string | null) ?? null;
  } else if (sectionId !== null) {
    const s = requireLive(ctx, 'section', sectionId, 'task.section_id');
    if (s.project_id !== projectId) fail('CONFLICT', 'de sectie hoort bij een ander project');
  }
  parentId = parentId ?? null;

  let orderKey: string;
  if (has(args, 'order_key')) {
    if (!isValidKey(args.order_key)) fail('INVALID_ARG', 'task.order_key: ongeldige volgordesleutel');
    orderKey = args.order_key as string;
  } else {
    orderKey = nextKey(ctx, ENTITIES.task, { project_id: projectId, section_id: sectionId, parent_id: parentId });
  }
  const kids = descendantIds(ctx.db, [id]);
  if (projectChanges) {
    // Leden van het oude project die het nieuwe niet zien, krijgen via deze lijst te horen dat de taak (en subtaken) weg is.
    // Leden van het nieuwe project krijgen via dezelfde lijst ook de opmerkingen en herinneringen die bij de taak horen.
    const log = ctx.db.prepare('INSERT INTO task_moves (task_id, from_project_id, rev, at) VALUES (?, ?, ?, ?)');
    for (const t of [id, ...kids]) log.run(t, row.project_id as string, ctx.rev, ctx.now);
  }
  updateRow(ctx, ENTITIES.task, id, { project_id: projectId, section_id: sectionId, parent_id: parentId, order_key: orderKey });

  // subtaken gaan mee naar hetzelfde project en dezelfde sectie
  for (const part of chunked(kids)) {
    ctx.db
      .prepare(`UPDATE tasks SET project_id = ?, section_id = ?, rev = ?, updated_at = ? WHERE id IN (${placeholders(part.length)})`)
      .run(projectId, sectionId, ctx.rev, ctx.now, ...part);
  }
  if (projectChanges) {
    // een toegewezen persoon die geen lid is van het nieuwe project, blijft niet toegewezen
    for (const part of chunked([id, ...kids])) {
      const stale = (ctx.db.prepare(`SELECT id, assignee_id FROM tasks WHERE assignee_id IS NOT NULL AND id IN (${placeholders(part.length)})`).all(...part) as Row[])
        .filter((t) => !canEditRole(roleOf(ctx.db, t.assignee_id as string, projectId)));
      for (const t of stale) updateRow(ctx, ENTITIES.task, t.id as string, { assignee_id: null });
    }
    const moved = { task_id: id, title: row.content, extra: { from_project: row.project_id, to_project: projectId } };
    activity.record(ctx, row.project_id as string, 'task_moved', moved);
    activity.record(ctx, projectId, 'task_moved', moved);
  } else if (sectionId !== ((row.section_id as string | null) ?? null)) {
    activity.record(ctx, projectId, 'task_moved', { task_id: id, title: row.content, extra: { from_section: (row.section_id as string | null) ?? null, to_section: sectionId } });
  }
}

function taskComplete(ctx: Ctx, args: Args): void {
  // `if_due` (optioneel): de datum die de afzender zag toen hij afvinkte. Is een terugkerende taak intussen al doorgeschoven
  // (op een ander apparaat, of vanuit de widget van de Android-app), dan is dit dezelfde afvinkactie en schuift hij niet nog eens door.
  // `if_count` (optioneel): de `completed_count` die de afzender zag. Bij "elke!" kan de volgende datum gelijk blijven aan de vorige
  // (vroeg afgevinkt); dan onderscheidt alleen de teller twee afvinkacties voor dezelfde beurt.
  for (const k of Object.keys(args)) if (k !== 'id' && k !== 'if_due' && k !== 'if_count' && k !== 'completed_on') fail('UNKNOWN_ARG', `onbekend argument "${k}"`);
  if (args.if_due !== undefined && !isValidDate(args.if_due)) fail('INVALID_ARG', 'if_due moet een geldige datum zijn');
  if (args.if_count !== undefined && !(Number.isSafeInteger(args.if_count) && (args.if_count as number) >= 0)) fail('INVALID_ARG', 'if_count moet een geheel getal vanaf 0 zijn');
  // `completed_on` (optioneel): de dag waarop de afzender afvinkte, voor "elke!" (volgende keer vanaf het afvinken). Alleen YYYY-MM-DD.
  if (args.completed_on !== undefined && !(typeof args.completed_on === 'string' && args.completed_on.length === 10 && isValidDate(args.completed_on))) fail('INVALID_ARG', 'completed_on moet een datum zijn (JJJJ-MM-DD)');
  const id = args.id as string;
  const row = requireLive(ctx, 'task', id, 'task.id');
  requireEditor(ctx, row.project_id);
  if (row.checked === 1) return; // al afgevinkt: herhaling is een no-op
  const due = row.due ? (JSON.parse(row.due as string) as { date: string; recurrence?: Recurrence }) : null;
  if (due?.recurrence && args.if_due !== undefined && args.if_due !== due.date) return; // al doorgeschoven: dezelfde afvinkactie, niets doen
  if (due?.recurrence && args.if_count !== undefined && args.if_count !== row.completed_count) return; // deze beurt is al geteld
  const count = (row.completed_count as number) + 1;
  // "elke!" telt vanaf de afvinkdag: die geeft de afzender mee; ontbreekt hij (widget of melding van de Android-app), dan is het
  // vandaag in de tijdzone van de gebruiker (anders UTC)
  const completedOn = due?.recurrence?.fromCompletion ? (args.completed_on ?? todayFor(ctx)) : undefined;
  const next = due?.recurrence ? nextDue(due.date, due.recurrence, completedOn) : null;
  notify.taskCompleted(ctx, row); // ook bij een terugkerende taak: die is voor deze keer afgevinkt
  activity.record(ctx, row.project_id as string, 'task_completed', { task_id: id, title: row.content, extra: due && next ? { recurring: true } : null });
  if (due && next) {
    // terugkerend: naar de volgende datum, blijft open
    updateRow(ctx, ENTITIES.task, id, { due: { ...due, date: next }, completed_count: count });
    // Instellingen › Algemeen › Subtaken resetten (van wie afvinkt): de afgevinkte subtaken gaan voor de volgende keer weer open
    if (resetsSubtasks(ctx)) {
      for (const part of chunked(descendantIds(ctx.db, [id]))) {
        ctx.db
          .prepare(`UPDATE tasks SET checked = 0, completed_at = NULL, rev = ?, updated_at = ? WHERE checked = 1 AND id IN (${placeholders(part.length)})`)
          .run(ctx.rev, ctx.now, ...part);
      }
    }
    return;
  }
  // Niet terugkerend, of er is geen volgende keer meer (de volgende datum valt na 9999-12-31): gewoon afvinken.
  updateRow(ctx, ENTITIES.task, id, { checked: true, completed_at: ctx.now, completed_count: count });
  for (const part of chunked(descendantIds(ctx.db, [id]))) {
    ctx.db
      .prepare(`UPDATE tasks SET checked = 1, completed_at = ?, rev = ?, updated_at = ? WHERE checked = 0 AND id IN (${placeholders(part.length)})`)
      .run(ctx.now, ctx.rev, ctx.now, ...part);
  }
}

/** Zet de gebruiker van dit verzoek "Subtaken resetten" aan (Instellingen › Algemeen)? */
function resetsSubtasks(ctx: Ctx): boolean {
  const row = ctx.db.prepare('SELECT general FROM user_settings WHERE owner_id = ?').get(ctx.userId) as { general: string | null } | undefined;
  try {
    return generalOf({ general: row?.general ? JSON.parse(row.general) : null }).reset_subtasks;
  } catch {
    return false;
  }
}

/** Vandaag (JJJJ-MM-DD) in de tijdzone van de gebruiker van dit verzoek; zonder ingestelde tijdzone, of bij een onbekende, UTC. */
function todayFor(ctx: Ctx): string {
  const row = ctx.db.prepare('SELECT timezone FROM user_settings WHERE owner_id = ?').get(ctx.userId) as { timezone: string | null } | undefined;
  try {
    return epochToFloating(Date.now(), row?.timezone ?? 'UTC').slice(0, 10);
  } catch {
    return new Date().toISOString().slice(0, 10); // een tijdzone die Intl niet kent
  }
}

function taskUncomplete(ctx: Ctx, args: Args): void {
  const id = onlyId(args);
  const row = requireLive(ctx, 'task', id, 'task.id');
  requireEditor(ctx, row.project_id);
  if (row.checked === 0) return;
  updateRow(ctx, ENTITIES.task, id, { checked: false, completed_at: null });
  activity.record(ctx, row.project_id as string, 'task_uncompleted', { task_id: id, title: row.content });
}

// ---------- delen ----------

function exactArgs(args: Args, allowed: string[]): void {
  for (const k of Object.keys(args)) if (!allowed.includes(k)) fail('UNKNOWN_ARG', `onbekend argument "${k}"`);
}

/** Een persoon uit een project en de bijbehorende gegevens halen: hun toewijzingen en herinneringen voor die taken. */
function removeMember(ctx: Ctx, projectId: string, userId: string): void {
  mark(ctx, 'project_members', 'project_id = ? AND user_id = ?', [projectId, userId]);
  forgetPrefs(ctx.db, projectId, userId);
  const tasks = (ctx.db.prepare('SELECT id FROM tasks WHERE project_id = ? AND is_deleted = 0').all(projectId) as Row[]).map((r) => r.id as string);
  for (const part of chunked(tasks)) {
    const ph = placeholders(part.length);
    mark(ctx, 'reminders', `owner_id = ? AND task_id IN (${ph})`, [userId, ...part]);
    const assigned = ctx.db.prepare(`SELECT id FROM tasks WHERE is_deleted = 0 AND assignee_id = ? AND id IN (${ph})`).all(userId, ...part) as Row[];
    for (const t of assigned) updateRow(ctx, ENTITIES.task, t.id as string, { assignee_id: null });
  }
  notify.forgetMember(ctx, userId, projectId, tasks);
}

function projectShare(ctx: Ctx, args: Args): void {
  exactArgs(args, ['project_id', 'username', 'role']);
  const project = requireLive(ctx, 'project', args.project_id, 'project_id');
  const id = project.id as string;
  if (isInboxId(id)) fail('CONFLICT', 'de Inbox kan niet worden gedeeld');
  requireOwner(ctx, id, 'alleen de eigenaar kan een project delen');
  if (typeof args.username !== 'string') fail('INVALID_ARG', 'username moet tekst zijn');
  // de rol van het nieuwe lid: kan bewerken (de standaard) of alleen lezen; eigenaar maken kan niet
  const role = args.role === undefined ? DEFAULT_SHARE_ROLE : args.role;
  const roleProblem = shareRoleProblem(role);
  if (roleProblem) fail('INVALID_ARG', roleProblem);
  const target = getUserByName(ctx.db, args.username);
  // zelfde melding voor "bestaat niet" en "geblokkeerd": zo is de lijst met gebruikers niet af te tasten
  if (!target || target.is_disabled) fail('NOT_FOUND', 'deze gebruiker bestaat niet');
  if (target.id === ctx.userId) return;
  // het project en de subprojecten waar de eigenaar ook eigenaar van is
  for (const p of projectTree(ctx.db, id)) {
    if (roleOf(ctx.db, ctx.userId, p) !== 'owner' || isMember(ctx.db, target.id, p)) continue;
    quota(ctx, `members:${p}`, LIMITS.membersPerProject, 'leden per project', () => countOf(ctx.db, 'SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND is_deleted = 0', p));
    insertRow(ctx, ENTITIES.member, newId(), { project_id: p, user_id: target.id, role });
    if (p === id) notify.projectShared(ctx, id, target.id);
    activity.record(ctx, p, 'member_added', { user_id: target.id, extra: { role } });
  }
}

/**
 * De rol van een lid wijzigen (`member` = kan bewerken, `viewer` = alleen lezen). Alleen de eigenaar, en niet van een eigenaar of
 * van jezelf. Geldt ook in de subprojecten waar jij eigenaar bent en de persoon lid is (zoals delen en eruit halen). Wordt iemand
 * lezer, dan vervallen zijn toewijzingen in die projecten: een lezer kan niet aan een taak werken.
 */
function memberUpdate(ctx: Ctx, args: Args): void {
  exactArgs(args, ['project_id', 'user_id', 'role']);
  const project = requireLive(ctx, 'project', args.project_id, 'project_id');
  const id = project.id as string;
  requireOwner(ctx, id, 'alleen de eigenaar kan de rol van een lid wijzigen');
  const userId = args.user_id;
  if (typeof userId !== 'string' || !ID_RE.test(userId)) fail('INVALID_ARG', 'ongeldig gebruikers-id');
  const roleProblem = shareRoleProblem(args.role);
  if (roleProblem) fail('INVALID_ARG', roleProblem);
  const role = args.role as Role;
  if (userId === ctx.userId) fail('CONFLICT', 'je eigen rol kun je niet wijzigen');
  const current = roleOf(ctx.db, userId, id);
  if (current === null) fail('NOT_FOUND', 'deze persoon is geen lid van het project');
  if (current === 'owner') fail('CONFLICT', 'de rol van een eigenaar kan niet worden gewijzigd');
  for (const p of projectTree(ctx.db, id)) {
    const before = roleOf(ctx.db, userId, p);
    if (roleOf(ctx.db, ctx.userId, p) !== 'owner' || before === null || before === 'owner' || before === role) continue;
    const m = ctx.db.prepare('SELECT id FROM project_members WHERE project_id = ? AND user_id = ? AND is_deleted = 0').get(p, userId) as Row;
    updateRow(ctx, ENTITIES.member, m.id as string, { role });
    if (!canEditRole(role)) {
      const assigned = ctx.db.prepare('SELECT id FROM tasks WHERE is_deleted = 0 AND project_id = ? AND assignee_id = ?').all(p, userId) as Row[];
      for (const t of assigned) updateRow(ctx, ENTITIES.task, t.id as string, { assignee_id: null });
    }
    activity.record(ctx, p, 'member_role', { user_id: userId, extra: { role, from: before } });
  }
}

/**
 * Het eigendom van een project overdragen aan een lid (ook een lezer): die wordt eigenaar, jij wordt lid (kan bewerken). Ook in de
 * subprojecten waar jij eigenaar bent en de ander lid is. Ieder houdt wat hij zag (projectPrefs.ts): jouw favoriet, inklapstand,
 * weergave en volgorde gaan naar jouw eigen voorkeuren, die van de nieuwe eigenaar komen in het project.
 */
function projectTransfer(ctx: Ctx, args: Args): void {
  exactArgs(args, ['project_id', 'user_id']);
  const project = requireLive(ctx, 'project', args.project_id, 'project_id');
  const id = project.id as string;
  requireOwner(ctx, id, 'alleen de eigenaar kan het eigendom overdragen');
  const target = args.user_id;
  if (typeof target !== 'string' || !ID_RE.test(target)) fail('INVALID_ARG', 'ongeldig gebruikers-id');
  if (target === ctx.userId) fail('CONFLICT', 'je bent al eigenaar');
  const current = roleOf(ctx.db, target, id);
  if (current === null) fail('NOT_FOUND', 'deze persoon is geen lid van het project');
  if (current === 'owner') fail('CONFLICT', 'deze persoon is al eigenaar');
  const member = (p: string, u: string) => (ctx.db.prepare('SELECT id FROM project_members WHERE project_id = ? AND user_id = ? AND is_deleted = 0').get(p, u) as Row).id as string;
  for (const p of projectTree(ctx.db, id)) {
    const before = roleOf(ctx.db, target, p);
    if (roleOf(ctx.db, ctx.userId, p) !== 'owner' || before === null || before === 'owner') continue;
    const row = getRow(ctx.db, ENTITIES.project, p)!;
    const api = toApi(ENTITIES.project, row);
    // wat jij zag wordt jouw eigen voorkeur; wat de nieuwe eigenaar zag, komt in het project
    savePrefs(ctx, p, { is_favorite: api.is_favorite, is_collapsed: api.is_collapsed, view_style: api.view_style, order_key: api.order_key });
    const theirs = ctx.db.prepare('SELECT * FROM project_prefs WHERE project_id = ? AND user_id = ?').get(p, target) as Row | undefined;
    updateRow(ctx, ENTITIES.project, p, {
      is_favorite: theirs?.is_favorite === 1, is_collapsed: theirs?.is_collapsed === 1,
      view_style: (theirs?.view_style as string | null) ?? api.view_style, order_key: (theirs?.order_key as string | null) ?? api.order_key,
    });
    forgetPrefs(ctx.db, p, target);
    updateRow(ctx, ENTITIES.member, member(p, target), { role: 'owner' });
    updateRow(ctx, ENTITIES.member, member(p, ctx.userId), { role: 'member' });
    activity.record(ctx, p, 'owner_changed', { user_id: target, extra: { from: before } });
  }
}

/**
 * Alle eigen meldingen als gelezen. `up_to` (optioneel, het `created_at` van de nieuwste melding die de afzender zag): wat daarna
 * binnenkwam blijft ongelezen, zodat "alles gelezen" op een apparaat dat even offline was geen melding wegwerkt die je nooit zag.
 */
function notificationReadAll(ctx: Ctx, args: Args): void {
  exactArgs(args, ['up_to']);
  const upTo = args.up_to;
  if (upTo !== undefined && (typeof upTo !== 'string' || upTo.length > 40 || !Number.isFinite(Date.parse(upTo)))) fail('INVALID_ARG', 'up_to moet een tijdstip zijn');
  // created_at staat er als ISO-tekst in UTC ("…Z", met milliseconden): vergelijk met hetzelfde formaat, anders telt een tijdstip
  // met een andere schrijfwijze (+01:00, zonder milliseconden) als tekst verkeerd
  const bound = upTo === undefined ? undefined : new Date(Date.parse(upTo as string)).toISOString();
  ctx.db
    .prepare(`UPDATE notifications SET is_read = 1, rev = ?, updated_at = ? WHERE owner_id = ? AND is_deleted = 0 AND is_read = 0${bound === undefined ? '' : ' AND created_at <= ?'}`)
    .run(ctx.rev, ctx.now, ctx.userId, ...(bound === undefined ? [] : [bound]));
}

function projectUnshare(ctx: Ctx, args: Args): void {
  exactArgs(args, ['project_id', 'user_id']);
  const project = requireLive(ctx, 'project', args.project_id, 'project_id');
  const id = project.id as string;
  requireOwner(ctx, id, 'alleen de eigenaar kan iemand uit een project halen');
  const userId = args.user_id;
  if (typeof userId !== 'string' || !ID_RE.test(userId)) fail('INVALID_ARG', 'ongeldig gebruikers-id');
  if (userId === ctx.userId) fail('CONFLICT', 'gebruik "verlaten" om er zelf uit te gaan');
  const role = roleOf(ctx.db, userId, id);
  if (role === null) fail('NOT_FOUND', 'deze persoon is geen lid van het project');
  if (role === 'owner') fail('CONFLICT', 'een eigenaar kan niet uit het project worden gehaald');
  for (const p of projectTree(ctx.db, id)) {
    const theirs = roleOf(ctx.db, userId, p);
    if (roleOf(ctx.db, ctx.userId, p) !== 'owner' || theirs === null || theirs === 'owner') continue;
    removeMember(ctx, p, userId);
    activity.record(ctx, p, 'member_removed', { user_id: userId });
  }
}

/**
 * Een eerdere versie van een notitie terugzetten (noteHistory.ts). De client stuurt titel en tekst van die versie mee om ze meteen te
 * tonen; de server neemt ze uit de bewaarde versie zelf. Niet in de prullenbak: daar is een notitie alleen te lezen.
 */
/**
 * Een notitie delen: `note_share { note_id, username, role }` (role `viewer` of `editor`, standaard `editor`). Alleen de eigenaar.
 * Een onbekende of geblokkeerde gebruiker geeft dezelfde melding (de lijst met gebruikers is niet af te tasten). Al gedeeld met
 * die persoon: dan krijgt de bestaande deling de nieuwe rol. Met jezelf delen doet niets.
 */
function noteShare(ctx: Ctx, args: Args): void {
  exactArgs(args, ['note_id', 'username', 'role']);
  const note = requireLive(ctx, 'note', args.note_id, 'note_id');
  if (note.owner_id !== ctx.userId) fail('FORBIDDEN', 'alleen de eigenaar kan een notitie delen');
  if (typeof args.username !== 'string') fail('INVALID_ARG', 'username moet tekst zijn');
  const role = args.role === undefined ? 'editor' : args.role;
  if (role !== 'viewer' && role !== 'editor') fail('INVALID_ARG', 'role moet viewer of editor zijn');
  const target = getUserByName(ctx.db, args.username);
  if (!target || target.is_disabled) fail('NOT_FOUND', 'deze gebruiker bestaat niet');
  if (target.id === ctx.userId) return;
  const existing = ctx.db.prepare('SELECT id, role FROM note_shares WHERE note_id = ? AND user_id = ? AND is_deleted = 0').get(note.id as string, target.id) as Row | undefined;
  if (existing) {
    if (existing.role !== role) updateRow(ctx, ENTITIES.note_share, existing.id as string, { role });
    return;
  }
  quota(ctx, `note_shares:${note.id as string}`, LIMITS.sharesPerNote, 'delingen per notitie', () => countOf(ctx.db, 'SELECT COUNT(*) AS n FROM note_shares WHERE note_id = ? AND is_deleted = 0', note.id as string));
  insertRow(ctx, ENTITIES.note_share, newId(), { note_id: note.id, user_id: target.id, role, owner_id: ctx.userId });
  notify.noteShared(ctx, note.id as string, target.id);
}

function noteRestore(ctx: Ctx, args: Args): void {
  exactArgs(args, ['id', 'revision_id', 'title', 'content']);
  const note = requireLive(ctx, 'note', args.id, 'note.id');
  if (note.trashed_at) fail('CONFLICT', 'een notitie in de prullenbak zet je eerst terug');
  if (!canEditNote(noteRole(ctx.db, ctx.userId, note.id))) fail('FORBIDDEN', 'je kunt deze notitie alleen lezen');
  const changes = restoreChanges(ctx, note, args.revision_id);
  if (changes) updateRow(ctx, ENTITIES.note, note.id as string, changes);
}

function projectLeave(ctx: Ctx, args: Args): void {
  exactArgs(args, ['project_id']);
  const project = requireLive(ctx, 'project', args.project_id, 'project_id');
  const id = project.id as string;
  if (isInboxId(id)) fail('CONFLICT', 'de Inbox kan niet worden verlaten');
  if (roleOf(ctx.db, ctx.userId, id) === 'owner') fail('CONFLICT', 'de eigenaar kan het project niet verlaten; verwijder het project of laat het door iemand anders overnemen');
  for (const p of projectTree(ctx.db, id)) {
    const mine = roleOf(ctx.db, ctx.userId, p);
    if (mine === null || mine === 'owner') continue; // lid of lezer: vertrekken kan
    removeMember(ctx, p, ctx.userId);
    activity.record(ctx, p, 'member_left', { user_id: ctx.userId });
  }
}

// ---------- commandoregister ----------

type Handler = (ctx: Ctx, args: Args) => void;
const HANDLERS: Record<string, Handler> = {};
for (const e of ENTITY_LIST) {
  // welke algemene commando's een entiteit heeft, staat in de definitie (zie shared/schema.js)
  const verbs = e.commands === false ? [] : e.commands ?? ['add', 'update', 'delete'];
  if (verbs.includes('add')) HANDLERS[`${e.name}_add`] = (ctx, args) => addEntity(ctx, e, args);
  if (verbs.includes('update')) HANDLERS[`${e.name}_update`] = (ctx, args) => updateEntity(ctx, e, args);
  if (verbs.includes('delete')) HANDLERS[`${e.name}_delete`] = (ctx, args) => deleteEntity(ctx, e, args);
}
HANDLERS.task_move = taskMove;
HANDLERS.task_complete = taskComplete;
HANDLERS.task_uncomplete = taskUncomplete;
HANDLERS.project_share = projectShare;
HANDLERS.project_unshare = projectUnshare;
HANDLERS.project_leave = projectLeave;
HANDLERS.note_restore = noteRestore;
HANDLERS.note_share = noteShare;
HANDLERS.member_update = memberUpdate;
HANDLERS.project_transfer = projectTransfer;
Object.assign(HANDLERS, restoreHandlers({ roleOf, quota, countOf })); // task_restore, section_restore (restore.ts)
HANDLERS.notification_read_all = notificationReadAll;
export const COMMAND_TYPES: string[] = Object.keys(HANDLERS).sort();

// ---------- wie hoort dat er iets veranderd is ----------

/**
 * De gebruikers die iets te zien krijgen van wat er na versienummer `since` is veranderd, plus `actor`. Alleen zij krijgen het
 * live-signaal (SSE) dat ze moeten synchroniseren; een ander hoort niet eens dát er iets gebeurde, laat staan hoe vaak.
 * Gebruikers die uit een project zijn gehaald tellen mee: zij moeten horen dat het project voor hen verdween.
 */
export function audienceSince(db: DatabaseSync, since: number, actor: string): Set<string> {
  const users = new Set<string>([actor]);
  const collect = (sql: string, ...params: number[]): void => { for (const r of db.prepare(sql).all(...params) as Row[]) if (typeof r.user_id === 'string') users.add(r.user_id); };
  // leden (ook oud-leden, in dezelfde ronde verwijderd) van elk project waarin iets is veranderd
  collect(
    `SELECT DISTINCT user_id FROM project_members WHERE project_id IN (
       SELECT id FROM projects WHERE rev > ?
       UNION SELECT project_id FROM sections WHERE rev > ?
       UNION SELECT project_id FROM tasks WHERE rev > ?
       UNION SELECT project_id FROM project_members WHERE rev > ?
       UNION SELECT project_id FROM comments WHERE rev > ? AND project_id IS NOT NULL
       UNION SELECT t.project_id FROM comments c JOIN tasks t ON t.id = c.task_id WHERE c.rev > ?
       UNION SELECT t.project_id FROM attachments a JOIN tasks t ON t.id = a.task_id WHERE a.rev > ?
       UNION SELECT project_id FROM attachments WHERE rev > ? AND project_id IS NOT NULL
       UNION SELECT from_project_id FROM task_moves WHERE rev > ?)`,
    since, since, since, since, since, since, since, since, since,
  );
  // wat van één persoon is: labels, filters, herinneringen, plaatsen en instellingen
  collect(
    `SELECT owner_id AS user_id FROM labels WHERE rev > ? UNION SELECT owner_id FROM filters WHERE rev > ?
     UNION SELECT owner_id FROM reminders WHERE rev > ? UNION SELECT owner_id FROM user_settings WHERE rev > ?
     UNION SELECT owner_id FROM places WHERE rev > ? UNION SELECT owner_id FROM templates WHERE rev > ?
     UNION SELECT owner_id FROM notifications WHERE rev > ? UNION SELECT owner_id FROM notes WHERE rev > ?
     UNION SELECT owner_id FROM note_files WHERE rev > ? UNION SELECT owner_id FROM alerts WHERE rev > ?`,
    since, since, since, since, since, since, since, since, since, since,
  );
  // gedeelde notities: eigenaar en ontvangers van wat er aan notities, hun bestanden en de delingen zelf veranderde
  collect(
    `SELECT owner_id AS user_id FROM note_shares WHERE rev > ? UNION SELECT user_id FROM note_shares WHERE rev > ?
     UNION SELECT s.user_id FROM note_shares s JOIN notes n ON n.id = s.note_id WHERE n.rev > ? AND s.is_deleted = 0
     UNION SELECT n.owner_id FROM note_files f JOIN notes n ON n.id = f.note_id WHERE f.rev > ?
     UNION SELECT s.user_id FROM note_files f JOIN note_shares s ON s.note_id = f.note_id WHERE f.rev > ? AND s.is_deleted = 0`,
    since, since, since, since, since,
  );
  // een hernoemd label van iemand anders zien ook de leden van projecten waar het op een taak staat
  for (const l of db.prepare('SELECT id FROM labels WHERE rev > ? AND is_deleted = 0').all(since) as Row[]) {
    for (const r of db
      .prepare(`SELECT DISTINCT m.user_id FROM tasks t JOIN project_members m ON m.project_id = t.project_id AND m.is_deleted = 0 WHERE t.is_deleted = 0 AND t.labels LIKE ?`)
      .all(`%${l.id as string}%`) as Row[]) users.add(r.user_id as string);
  }
  return users;
}

// ---------- het sync-verzoek ----------

export interface Command { type: string; uuid: string; args?: Args }
export interface SyncRequest { sync_token?: string; resource_types?: string[]; commands?: Command[] }
export type CommandStatus = 'ok' | { error_code: string; error: string };
export interface SyncResponse {
  sync_token: string;
  full_sync: boolean;
  /** true als niet alle resourcetypen zijn opgevraagd; sla dan het nieuwe token niet op. */
  partial: boolean;
  sync_status: Record<string, CommandStatus>;
  me: ReturnType<typeof publicMe>;
  /** De gebruiker zelf en iedereen met wie een project wordt gedeeld (alleen om namen te tonen). */
  users: { id: string; username: string; name: string }[];
  [resource: string]: unknown;
}

const UUID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** De weigering die een verzoek met `atomic` laat terugdraaien; `uuid` zegt welk commando het was. */
export class AtomicFailure extends SyncError {
  uuid: string;
  constructor(uuid: string, status: Exclude<CommandStatus, 'ok'>) {
    super(status.error_code, status.error);
    this.uuid = uuid;
  }
}

const MAX_COMMANDS = 100;
const COMMAND_RETENTION_DAYS = 30;
/** Hoe lang de sync onthoudt welke taken naar een ander project zijn verhuisd (voor wie die taak kende en het nieuwe project niet ziet). */
export const TASK_MOVES_RETENTION_DAYS = 90;

/** Het hoogste versienummer waarvan het verhuis-logboek is opgeruimd; wie een ouder token heeft, moet opnieuw beginnen. */
function taskMovesFloor(db: DatabaseSync): number {
  return Number((db.prepare("SELECT value FROM meta WHERE key = 'task_moves_floor'").get() as Row | undefined)?.value ?? 0);
}

/** Ruimt verhuis-regels op die ouder zijn dan de bewaartermijn, en onthoudt tot welk versienummer dat is gebeurd. */
export function pruneTaskMoves(db: DatabaseSync, nowMs: number = Date.now()): number {
  const cutoff = new Date(nowMs - TASK_MOVES_RETENTION_DAYS * 86_400_000).toISOString();
  const oldest = (db.prepare('SELECT MAX(rev) AS r FROM task_moves WHERE at < ?').get(cutoff) as Row).r;
  if (oldest === null || oldest === undefined) return 0;
  const floor = Math.max(taskMovesFloor(db), Number(oldest));
  db.prepare("INSERT INTO meta (key, value) VALUES ('task_moves_floor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(floor));
  return Number(db.prepare('DELETE FROM task_moves WHERE at < ?').run(cutoff).changes);
}

function resolveResources(requested: unknown): { include: Set<string>; partial: boolean } {
  const list = requested === undefined ? ['all'] : requested;
  if (!Array.isArray(list) || list.length === 0 || list.length > 40 || !list.every((x) => typeof x === 'string')) {
    fail('INVALID_REQUEST', 'resource_types moet een niet-lege lijst met tekst zijn');
  }
  const names = list as string[];
  const include = new Set<string>(names.includes('all') ? RESOURCE_NAMES : []);
  for (const n of names) {
    if (n === 'all') continue;
    const neg = n.startsWith('-');
    const name = neg ? n.slice(1) : n;
    if (!RESOURCE_NAMES.includes(name)) fail('INVALID_REQUEST', `onbekend resourcetype "${n}"`);
    if (neg) include.delete(name);
    else include.add(name);
  }
  return { include, partial: include.size !== RESOURCE_NAMES.length };
}

/** De voorwaarde (SQL) die bepaalt welke rijen van een entiteit deze gebruiker nu mag zien. */
function visibility(name: EntityName, uid: string): { sql: string; params: string[] } {
  const tasksOfMine = `SELECT id FROM tasks WHERE project_id IN (${MY_PROJECTS})`;
  switch (name) {
    case 'project': return { sql: `id IN (${MY_PROJECTS})`, params: [uid] };
    case 'section': case 'task': case 'member': return { sql: `project_id IN (${MY_PROJECTS})`, params: [uid] };
    case 'comment': return { sql: `(project_id IN (${MY_PROJECTS}) OR task_id IN (${tasksOfMine}))`, params: [uid, uid] };
    case 'attachment': return { sql: `(task_id IN (${tasksOfMine}) OR project_id IN (${MY_PROJECTS}))`, params: [uid, uid] };
    case 'label':
      // Een verwijderd label staat op geen taak meer (label_delete haalt het in dezelfde stap overal weg), dus het spoor
      // ({id, is_deleted}, zonder inhoud) gaat naar iedereen die een project deelt met de eigenaar: anders bleef het label bij
      // de andere leden staan.
      return {
        sql: `(owner_id = ? OR id IN (SELECT j.value FROM tasks t, json_each(t.labels) j WHERE t.is_deleted = 0 AND t.project_id IN (${MY_PROJECTS}))`
          + ` OR (is_deleted = 1 AND owner_id IN (SELECT pm.user_id FROM project_members pm WHERE pm.is_deleted = 0 AND pm.project_id IN (${MY_PROJECTS}))))`,
        params: [uid, uid, uid],
      };
    case 'filter': case 'settings': case 'place': case 'template': case 'alert': return { sql: 'owner_id = ?', params: [uid] };
    case 'note': return { sql: `(owner_id = ? OR id IN (${NOTES_SHARED_WITH}))`, params: [uid, uid] };
    case 'note_file': return { sql: `note_id IN (${NOTES_I_SEE})`, params: [uid, uid] };
    case 'note_share': return { sql: '(owner_id = ? OR user_id = ?)', params: [uid, uid] };
    case 'reminder': return { sql: `(owner_id = ? AND task_id IN (${tasksOfMine}))`, params: [uid, uid] };
    case 'notification': return { sql: `(owner_id = ? AND (project_id IN (${MY_PROJECTS}) OR task_id IN (${tasksOfMine}) OR note_id IN (${NOTES_I_SEE})))`, params: [uid, uid, uid, uid, uid] };
  }
}

// Projecten die de gebruiker sinds het token erbij kreeg (en dus nog helemaal niet kent), als subquery. Een subquery in plaats
// van een lijst met waarden: een lijst groeit met de gegevens mee en SQLite staat er hooguit 32766 in één query toe.
const GAINED = 'SELECT project_id FROM project_members WHERE user_id = ? AND is_deleted = 0 AND rev > ?';
// Het deel daarvan dat de gebruiker nooit eerder had: wie al eens lid was en tussendoor is verwijderd, kan er nog gegevens van
// hebben, en moet dus ook horen wat er in de tussentijd is verwijderd (alleen als {id, is_deleted}, zonder inhoud).
const GAINED_NEW = `${GAINED} AND project_id NOT IN (SELECT project_id FROM project_members WHERE user_id = ? AND is_deleted = 1)`;
const MOVED_SINCE = 'SELECT task_id FROM task_moves WHERE rev > ?';

/** Alles van de projecten in `projects` (een subquery met zijn waarden), ook als het oud is (rev ≤ token). */
function inProjects(name: EntityName, uid: string, projects: string, params: (string | number)[]): { sql: string; params: (string | number)[] } | null {
  const tasksIn = `SELECT id FROM tasks WHERE project_id IN (${projects})`;
  switch (name) {
    case 'project': return { sql: `id IN (${projects})`, params: [...params] };
    case 'section': case 'task': case 'member': return { sql: `project_id IN (${projects})`, params: [...params] };
    case 'comment': return { sql: `(project_id IN (${projects}) OR task_id IN (${tasksIn}))`, params: [...params, ...params] };
    case 'attachment': return { sql: `(task_id IN (${tasksIn}) OR project_id IN (${projects}))`, params: [...params, ...params] };
    case 'reminder': return { sql: `(owner_id = ? AND task_id IN (${tasksIn}))`, params: [uid, ...params] };
    case 'notification': return { sql: `(owner_id = ? AND (project_id IN (${projects}) OR task_id IN (${tasksIn})))`, params: [uid, ...params, ...params] };
    default: return null;
  }
}

function collectResources(db: DatabaseSync, uid: string, include: Set<string>, since: number, full: boolean, response: SyncResponse): void {
  // Projecten waar de gebruiker uit is gehaald.
  const lost = full
    ? []
    : (db
        .prepare(`SELECT DISTINCT project_id FROM project_members WHERE user_id = ? AND is_deleted = 1 AND rev > ? AND project_id NOT IN (${MY_PROJECTS})`)
        .all(uid, since, uid) as Row[]).map((r) => r.project_id as string);
  // Taken die naar een project verhuisden dat deze gebruiker niet ziet, terwijl die ze wel kende.
  const moved = full
    ? []
    : (db
        .prepare(
          `SELECT DISTINCT m.task_id FROM task_moves m JOIN tasks t ON t.id = m.task_id
           WHERE m.rev > ? AND m.from_project_id IN (${MY_PROJECTS}) AND t.project_id NOT IN (${MY_PROJECTS})`,
        )
        .all(since, uid, uid) as Row[]).map((r) => r.task_id as string);
  // Notities die niet meer met deze gebruiker gedeeld zijn (weggehaald, of de notitie is verwijderd) en die hij ook niet zelf heeft.
  const lostNotes = full
    ? []
    : (db.prepare(`SELECT DISTINCT note_id FROM note_shares WHERE user_id = ? AND is_deleted = 1 AND rev > ?
                   AND note_id NOT IN (${NOTES_SHARED_WITH}) AND note_id NOT IN (SELECT id FROM notes WHERE owner_id = ?)`)
      .all(uid, since, uid, uid) as Row[]).map((r) => r.note_id as string);
  const SHARED_SINCE = 'SELECT note_id FROM note_shares WHERE user_id = ? AND is_deleted = 0 AND rev > ?';
  for (const e of ENTITY_LIST) {
    if (!include.has(e.resource)) continue;
    const vis = visibility(e.name, uid);
    let where = vis.sql;
    const params: (string | number)[] = [...vis.params];
    if (full) {
      where += ' AND is_deleted = 0';
    } else {
      // Wat de gebruiker sinds het token wel mag zien maar niet kent, ook als het zelf oud is (rev ≤ token):
      //  - alles van een project waar hij net lid van werd;
      //  - de opmerkingen en herinneringen van een taak die naar een project van hem is verhuisd;
      //  - labels van anderen die op een taak in zijn projecten zijn gekomen.
      const extra: string[] = [];
      const extraParams: (string | number)[] = [];
      const np = inProjects(e.name, uid, GAINED, [uid, since]);
      if (np) { extra.push(np.sql); extraParams.push(...np.params); }
      if (e.name === 'comment' || e.name === 'attachment') { extra.push(`task_id IN (${MOVED_SINCE})`); extraParams.push(since); }
      if (e.name === 'reminder' || e.name === 'notification') { extra.push(`(owner_id = ? AND task_id IN (${MOVED_SINCE}))`); extraParams.push(uid, since); }
      // een notitie die net met je gedeeld is: de notitie en haar bestanden, ook als ze zelf niet veranderden
      if (e.name === 'note') { extra.push(`id IN (${SHARED_SINCE})`); extraParams.push(uid, since); }
      if (e.name === 'note_file') { extra.push(`note_id IN (${SHARED_SINCE})`); extraParams.push(uid, since); }
      // een project waarvan alleen de eigen voorkeuren veranderden (projectPrefs.ts): alleen voor deze gebruiker opnieuw
      if (e.name === 'project') { extra.push(`id IN (${PREFS_CHANGED})`); extraParams.push(uid, since); }
      if (e.name === 'label') {
        extra.push(`id IN (SELECT j.value FROM tasks t, json_each(t.labels) j WHERE t.is_deleted = 0 AND t.project_id IN (${MY_PROJECTS}) AND (t.rev > ? OR t.project_id IN (${GAINED})))`);
        extraParams.push(uid, since, uid, since);
      }
      where += ` AND (rev > ?${extra.length ? ` OR (is_deleted = 0 AND (${extra.join(' OR ')}))` : ''})`;
      params.push(since, ...extraParams);
      // Verwijderde rijen van een project dat de gebruiker nooit eerder had, zijn voor hem niet bestaand: niets sturen.
      const fresh = inProjects(e.name, uid, GAINED_NEW, [uid, since, uid]);
      // COALESCE: een opmerking bij een taak heeft project_id NULL, en `NULL IN (…)` is zonder COALESCE onbekend in plaats van onwaar;
      // NOT van onbekend is ook onbekend, en dan viel de verwijderde opmerking (of herinnering) uit de delta zodra de gebruiker
      // in dezelfde ronde een nieuw project kreeg.
      if (fresh) { where += ` AND NOT COALESCE(is_deleted = 1 AND (${fresh.sql}), 0)`; params.push(...fresh.params); }
    }
    // Een verwijderde rij gaat nooit met zijn inhoud mee, alleen als {id, is_deleted}: dat is wat een client nodig heeft om
    // hem op te ruimen. De inhoud van wat is verwijderd, hoort niet bij iemand te komen die er nooit bij was.
    let out = (db.prepare(`SELECT * FROM ${e.table} WHERE ${where} ORDER BY rev, id`).all(...params) as Row[])
      .map((row) => (row.is_deleted === 1 ? { id: row.id, is_deleted: true } : toApi(e, row)));
    // een gedeeld project met de eigen favoriet, inklapstand, weergave en volgorde van deze gebruiker
    if (e.name === 'project' && out.length > 0) {
      const mine = prefsOf(db, uid);
      out = out.map((p) => personalize(p, mine));
    }
    // verdwenen toegang: de client verwijdert het project met alles erin
    if (e.name === 'project') for (const p of lost) out.push({ id: p, is_deleted: true });
    if (e.name === 'task') for (const t of moved) out.push({ id: t, is_deleted: true });
    // een notitie die je niet meer ziet: weg, met haar bestanden
    if (e.name === 'note') for (const n of lostNotes) out.push({ id: n, is_deleted: true });
    if (e.name === 'note_file' && lostNotes.length) {
      for (const part of chunked(lostNotes)) {
        for (const f of db.prepare(`SELECT id FROM note_files WHERE note_id IN (${placeholders(part.length)})`).all(...part) as Row[]) out.push({ id: f.id, is_deleted: true });
      }
    }
    response[e.resource] = out;
  }
}

/**
 * @param options.atomic alles of niets: weigert de server één commando (of weigerde hij het eerder), dan wordt het hele verzoek
 *   teruggedraaid, ook wat al gelukt was en het commandoregister, en volgt een SyncError met de code van dat commando (`uuid`
 *   erbij). Voor snel toevoegen (quickadd.ts): een nieuw label zonder de taak waarvoor het was, blijft dan niet achter.
 */
export function handleSync(db: DatabaseSync, req: unknown, userId: string, options: { atomic?: boolean } = {}): SyncResponse {
  if (!req || typeof req !== 'object' || Array.isArray(req)) fail('INVALID_REQUEST', 'verzoek moet een JSON-object zijn');
  const r = req as SyncRequest;
  const token = r.sync_token ?? '*';
  if (typeof token !== 'string' || !/^(\*|\d{1,15}|[0-9a-f]{1,32}-\d{1,15})$/.test(token)) fail('INVALID_REQUEST', 'sync_token moet "*" of een token van de server zijn');
  const commands = r.commands ?? [];
  if (!Array.isArray(commands) || commands.length > MAX_COMMANDS) fail('INVALID_REQUEST', `commands moet een lijst van maximaal ${MAX_COMMANDS} zijn`);
  const { include, partial } = resolveResources(r.resource_types);
  for (const c of commands) {
    if (!c || typeof c !== 'object' || typeof c.type !== 'string' || typeof c.uuid !== 'string' || !UUID_RE.test(c.uuid)) {
      fail('INVALID_REQUEST', 'elk commando heeft een type en een uuid (8-64 tekens uit [A-Za-z0-9_-]) nodig');
    }
    if (c.args !== undefined && (typeof c.args !== 'object' || c.args === null || Array.isArray(c.args))) fail('INVALID_REQUEST', 'args moet een object zijn');
  }

  const status: Record<string, CommandStatus> = {};
  db.exec('BEGIN IMMEDIATE');
  try {
    const me = getUserById(db, userId);
    if (!me || me.is_disabled) fail('UNAUTHORIZED', 'gebruiker bestaat niet of is geblokkeerd');
    const now = new Date().toISOString();
    // een account van vóór de persoonlijke instellingen krijgt ze hier alsnog (eenmalig, met een eigen versienummer)
    if (!db.prepare('SELECT 1 FROM user_settings WHERE owner_id = ?').get(userId)) ensureSettings({ db, rev: bumpRev(db), now, userId });
    if (commands.length > 0) {
      const cutoff = new Date(Date.now() - COMMAND_RETENTION_DAYS * 86_400_000).toISOString();
      db.prepare('DELETE FROM command_log WHERE at < ?').run(cutoff);
      pruneTaskMoves(db);
      notify.pruneNotifications(db);
      activity.pruneActivity(db);
    }
    const counts = new Map<string, number>(); // tellingen voor de limieten, gedeeld door de commando's van dit verzoek
    const touched = new Set<string>(); // projecten waarvan het activiteitenlogboek groeide (zie activity.capProjects)
    for (const cmd of commands) {
      const seen = db.prepare('SELECT status, error_code, error FROM command_log WHERE user_id = ? AND uuid = ?').get(userId, cmd.uuid) as Row | undefined;
      if (seen) {
        status[cmd.uuid] = seen.status === 'ok' ? 'ok' : { error_code: seen.error_code as string, error: seen.error as string };
        if (options.atomic && seen.status !== 'ok') throw new AtomicFailure(cmd.uuid, { error_code: seen.error_code as string, error: seen.error as string });
        continue;
      }
      db.exec('SAVEPOINT cmd');
      let rev = 0;
      let result: CommandStatus;
      try {
        const handler = Object.hasOwn(HANDLERS, cmd.type) ? HANDLERS[cmd.type] : undefined;
        if (!handler) fail('UNKNOWN_COMMAND', `onbekend commando "${cmd.type}"`);
        rev = bumpRev(db);
        handler({ db, rev, now, userId, counts, activity: touched }, cmd.args ?? {});
        result = 'ok';
        db.exec('RELEASE cmd');
      } catch (err) {
        db.exec('ROLLBACK TO cmd');
        db.exec('RELEASE cmd');
        if (!(err instanceof SyncError)) console.error('onverwachte fout in commando', cmd.type, err);
        const se = err instanceof SyncError ? err : new SyncError('INTERNAL', 'interne fout');
        result = { error_code: se.code, error: se.message };
        rev = currentRev(db);
        if (options.atomic) throw new AtomicFailure(cmd.uuid, result);
      }
      db.prepare('INSERT INTO command_log (user_id, uuid, type, status, error_code, error, rev, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
        userId, cmd.uuid, cmd.type.slice(0, 64), result === 'ok' ? 'ok' : 'error', result === 'ok' ? null : result.error_code, result === 'ok' ? null : result.error, rev, now,
      );
      status[cmd.uuid] = result;
    }

    activity.capProjects(db, touched);
    const cur = currentRev(db);
    const known = sinceOf(db, token);
    let since = known ?? 0;
    let full = known === null; // nieuw, een andere database, of een teruggezette back-up: opnieuw beginnen
    if (since > cur) { since = 0; full = true; } // de server is teruggezet: de client moet opnieuw beginnen
    // Een token van vóór het opgeruimde deel van het verhuis-logboek: de server weet niet meer welke taken er sindsdien
    // uit zijn projecten zijn verhuisd, dus de client moet opnieuw beginnen.
    // ouder dan wat er van verhuizingen of verwijderde meldingen nog bewaard is: alleen een volledige sync is dan nog juist
    if (!full && since < Math.max(taskMovesFloor(db), notify.notificationsFloor(db))) { since = 0; full = true; }
    const response: SyncResponse = { sync_token: tokenFor(db, cur), full_sync: full, partial, sync_status: status, me: publicMe(me), users: peersOf(db, userId) };
    collectResources(db, userId, include, since, full, response);
    db.exec('COMMIT');
    return response;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* transactie was al afgesloten */ }
    throw err;
  }
}
