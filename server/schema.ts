// De SQL-kant van het datamodel. De entiteitsdefinities zelf staan in ../shared/schema.js (gedeeld met de client).
// Alle tabel- en kolomnamen in SQL komen uitsluitend uit die definities, nooit uit invoer van buiten.

import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ENTITIES as SHARED_ENTITIES, ENTITY_LIST as SHARED_LIST, ID_RE, INBOX_ID, INBOX_PREFIX, isInboxId, RESOURCE_NAMES, settingsId, validateValue as sharedValidate } from '../shared/schema.js';

export type EntityName = 'project' | 'section' | 'task' | 'label' | 'comment' | 'attachment' | 'reminder' | 'filter' | 'member' | 'settings' | 'place' | 'template' | 'note' | 'note_file' | 'note_share' | 'alert' | 'notification';
export type ColType = 'text' | 'int' | 'real' | 'bool' | 'json';

export interface Col {
  name: string;
  type: ColType;
  required?: boolean;
  nullable?: boolean;
  default?: unknown;
  maxLen?: number;
  min?: number;
  max?: number;
  oneOf?: readonly (string | number)[];
  ref?: EntityName;
  orderKey?: boolean;
  immutable?: boolean;
  serverManaged?: boolean;
  stamp?: boolean;
  check?: (v: unknown) => string | null;
}

export interface Entity {
  name: EntityName;
  table: string;
  resource: string;
  cols: Col[];
  commands?: false | readonly ('add' | 'update' | 'delete')[];
}

export const ENTITIES = SHARED_ENTITIES as Record<EntityName, Entity>;
export const ENTITY_LIST = SHARED_LIST as Entity[];
export const validateValue = sharedValidate as (col: Col, v: unknown) => string | null;
export { ID_RE, INBOX_ID, INBOX_PREFIX, isInboxId, RESOURCE_NAMES, settingsId };

/** Versie van de tabelindeling; staat in `meta` zodat een nieuwere server een oudere database kan herkennen en bijwerken. */
// 3: plaatsen, 4: bijlagen, 5: sjablonen, 6: meldingen bij samenwerken, 7: rollen (lezer) en het activiteitenlogboek,
// 8: tweestapsverificatie en het soort apparaat per sessie, 9: inloggen via OIDC (gekoppelde identiteiten en eenmalige inlogcodes),
// 10: persoonlijke voorkeuren in een gedeeld project (project_prefs) en uitnodigingslinks (project_invites),
// 11: bijlagen bij een opmerking op een project, 12: losse herinneringen (alerts)
// (alle komen er met CREATE TABLE IF NOT EXISTS of een nieuwe, optionele kolom bij)
export const SCHEMA_VERSION = 12;

const SQL_TYPE: Record<ColType, string> = { text: 'TEXT', int: 'INTEGER', real: 'REAL', bool: 'INTEGER', json: 'TEXT' };

/**
 * Maakt alle tabellen en indexen aan (idempotent) en werkt een database uit een eerdere versie bij.
 * Een nieuwe database bevat daarna nog geen gebruikers en geen projecten: gebruikers komen uit `createUser`
 * (zie users.ts), en elke gebruiker krijgt daarbij een eigen Inbox.
 */
/** Bouwt de tabel van een entiteit opnieuw op volgens het schema van nu (bijvoorbeeld als een kolom niet meer verplicht is), met dezelfde rijen. */
function rebuildTable(db: DatabaseSync, e: (typeof ENTITY_LIST)[number]): void {
  const cols = e.cols.map((c) => `${c.name} ${SQL_TYPE[c.type]}${c.required ? ' NOT NULL' : ''}`).join(', ');
  const have = new Set((db.prepare(`SELECT name FROM pragma_table_info('${e.table}')`).all() as { name: string }[]).map((r) => r.name));
  const copy = ['id', ...e.cols.map((c) => c.name), 'rev', 'is_deleted', 'created_at', 'updated_at'].filter((n) => have.has(n));
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE ${e.table}_new (
      id TEXT PRIMARY KEY, ${cols},
      rev INTEGER NOT NULL, is_deleted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`);
    db.exec(`INSERT INTO ${e.table}_new (${copy.join(', ')}) SELECT ${copy.join(', ')} FROM ${e.table}`);
    db.exec(`DROP TABLE ${e.table}`);
    db.exec(`ALTER TABLE ${e.table}_new RENAME TO ${e.table}`);
    db.exec(`CREATE INDEX IF NOT EXISTS ${e.table}_rev ON ${e.table} (rev)`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function createSchema(db: DatabaseSync): void {
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000'); // de beheeropdrachten (user add) kunnen naast een draaiende server schrijven
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec("INSERT OR IGNORE INTO meta (key, value) VALUES ('rev', '0')");
  // de epoch van deze database (zie epochOf in rows.ts): een database zonder krijgt er een, en alle apparaten beginnen één keer opnieuw
  db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('epoch', ?)").run(randomBytes(6).toString('hex'));

  db.exec(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    username_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    is_disabled INTEGER NOT NULL DEFAULT 0,
    inbox_project_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    password_changed_at TEXT NOT NULL
  )`);
  // Eén sessie per apparaat. Alleen de hash van het token staat in de database.
  db.exec(`CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    token_hash TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    revoked_at TEXT
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)');
  // Versie 8. Het soort apparaat ("browser/Firefox/Windows", zonder versienummers; zie describeUserAgent in users.ts).
  addColumnIfMissing(db, 'sessions', 'device', 'TEXT');
  // Inloggen zonder "onthoud mij": `short` = 1, en de sessie verloopt na SHORT_IDLE_MS zonder gebruik (users.ts).
  addColumnIfMissing(db, 'sessions', 'short', 'INTEGER');
  // Tweestapsverificatie (zie totp.ts). Het geheim staat versleuteld; `totp_last_step` is het laatst gebruikte tijdvak (een code
  // geldt maar één keer); `totp_pending` is een nieuw geheim dat nog met een code moet worden bevestigd.
  for (const [col, type] of [['totp_secret', 'TEXT'], ['totp_enabled_at', 'TEXT'], ['totp_last_step', 'INTEGER'], ['totp_pending', 'TEXT'], ['totp_pending_at', 'TEXT']]) {
    addColumnIfMissing(db, 'users', col, type);
  }
  // Herstelcodes: alleen de HMAC staat erin; een gebruikte code houdt `used_at`.
  db.exec(`CREATE TABLE IF NOT EXISTS recovery_codes (
    user_id TEXT NOT NULL REFERENCES users(id),
    code_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    used_at TEXT,
    PRIMARY KEY (user_id, code_hash)
  )`);

  // Versie 9. Inloggen via OIDC (zie sso.ts): welke identiteit bij de provider (`issuer` + `subject`) bij welk account hoort.
  // Eén identiteit per account per provider, en een identiteit hoort bij hooguit één account.
  db.exec(`CREATE TABLE IF NOT EXISTS oidc_identities (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    last_login_at TEXT,
    PRIMARY KEY (issuer, subject)
  )`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS oidc_identities_user ON oidc_identities (user_id, issuer)');
  // Eenmalige inlogcodes: na een gelukte terugkeer van de provider (de app wisselt hem in voor een sessie) en de noodcode van de
  // beheerder (`user signin-code`). Alleen de hash staat erin; `binding_hash` is de hash van het geheim dat alleen de app kent die
  // de poging begon (een onderschepte code is zonder dat geheim niets waard). Na een paar minuten verlopen; de server ruimt op.
  db.exec(`CREATE TABLE IF NOT EXISTS login_codes (
    code_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL,
    binding_hash TEXT,
    device TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`);

  // Idempotentie: elk commando-uuid wordt per gebruiker precies één keer uitgevoerd; een herhaling krijgt dezelfde uitkomst.
  // Per gebruiker, zodat het uuid van de één nooit het commando van een ander kan overslaan.
  db.exec(`CREATE TABLE IF NOT EXISTS command_log (
    user_id TEXT NOT NULL, uuid TEXT NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL, error_code TEXT, error TEXT, rev INTEGER NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (user_id, uuid)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS command_log_at ON command_log (at)');
  // Een taak die naar een ander project verhuist, verdwijnt voor wie dat project niet ziet. Dit logboek laat de sync
  // vertellen wie de taak kende maar hem nu niet meer ziet (zie collectResources in sync.ts).
  // `at` (tijdstip van verhuizen) laat het logboek na verloop van tijd opruimen; zie pruneTaskMoves in sync.ts.
  db.exec('CREATE TABLE IF NOT EXISTS task_moves (task_id TEXT NOT NULL, from_project_id TEXT NOT NULL, rev INTEGER NOT NULL, at TEXT)');
  if (!(db.prepare('PRAGMA table_info(task_moves)').all() as { name: string }[]).some((c) => c.name === 'at')) {
    db.exec('ALTER TABLE task_moves ADD COLUMN at TEXT'); // database van vóór het opruimen: de bestaande regels tellen vanaf nu
    db.prepare('UPDATE task_moves SET at = ? WHERE at IS NULL').run(new Date().toISOString());
  }
  db.exec('CREATE INDEX IF NOT EXISTS task_moves_rev ON task_moves (rev)');
  db.exec('DROP TABLE IF EXISTS commands'); // versie 0.1: zonder gebruiker; alle apparaten moeten toch opnieuw inloggen

  // Apparaten die meldingen in de browser willen (Web Push), en welke herinneringen al verstuurd zijn (zie push.ts).
  db.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    session_id TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    lang TEXT NOT NULL DEFAULT 'nl',
    created_at TEXT NOT NULL,
    last_success_at TEXT,
    last_error TEXT,
    last_error_at TEXT
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS push_user ON push_subscriptions (user_id)');
  db.exec(`CREATE TABLE IF NOT EXISTS reminder_deliveries (
    reminder_id TEXT NOT NULL, moment TEXT NOT NULL, user_id TEXT NOT NULL, sent_at TEXT NOT NULL,
    PRIMARY KEY (reminder_id, moment)
  )`);

  // De bestanden bij bijlagen (zie attachments.ts). Eén rij per geüpload bestand, vanaf de upload; `linked` wordt 1 zodra het
  // commando attachment_add het aan een bijlage heeft gekoppeld. Wat zo lang niet gekoppeld wordt, ruimt de server op.
  // `key` is de naam op schijf (willekeurig, nooit de naam van de gebruiker). De metagegevens van de bijlage zelf staan in `attachments`.
  db.exec(`CREATE TABLE IF NOT EXISTS attachment_files (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    mime TEXT NOT NULL,
    key TEXT NOT NULL UNIQUE,
    linked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS attachment_files_user ON attachment_files (user_id)');
  db.exec('CREATE INDEX IF NOT EXISTS attachment_files_task ON attachment_files (task_id)');
  // Een bestand bij een notitie (note_file) staat in dezelfde tabel, met note_id en een lege task_id (die kolom is verplicht).
  if (!(db.prepare('PRAGMA table_info(attachment_files)').all() as { name: string }[]).some((c) => c.name === 'note_id')) {
    db.exec('ALTER TABLE attachment_files ADD COLUMN note_id TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS attachment_files_note ON attachment_files (note_id)');
  if (!(db.prepare("SELECT name FROM pragma_table_info('attachment_files')").all() as { name: string }[]).some((r) => r.name === 'project_id')) {
    db.exec('ALTER TABLE attachment_files ADD COLUMN project_id TEXT'); // bij een opmerking op een project (versie 11)
  }

  for (const e of ENTITY_LIST) {
    const cols = e.cols.map((c) => `${c.name} ${SQL_TYPE[c.type]}${c.required ? ' NOT NULL' : ''}`).join(', ');
    db.exec(`CREATE TABLE IF NOT EXISTS ${e.table} (
      id TEXT PRIMARY KEY, ${cols},
      rev INTEGER NOT NULL, is_deleted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`);
    addMissingColumns(db, e);
    db.exec(`CREATE INDEX IF NOT EXISTS ${e.table}_rev ON ${e.table} (rev)`);
  }
  // Versie 11. Bijlagen bij een opmerking op een project: task_id mag leeg zijn (dan project_id). Een database van daarvoor heeft
  // task_id NOT NULL; die tabel wordt één keer opnieuw opgebouwd, met dezelfde rijen.
  const taskCol = db.prepare("SELECT \"notnull\" AS nn FROM pragma_table_info('attachments') WHERE name = 'task_id'").get() as { nn?: number } | undefined;
  if (taskCol?.nn === 1) rebuildTable(db, ENTITIES.attachment);
  // Versie 10. Persoonlijke voorkeuren in een gedeeld project (projectPrefs.ts): favoriet, ingeklapt, weergave en de plek in de
  // zijbalk van een lid dat geen eigenaar is. Geen entiteit: de sync legt ze over het project heen.
  const hadPrefs = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_prefs'").get() !== undefined;
  db.exec(`CREATE TABLE IF NOT EXISTS project_prefs (
    project_id TEXT NOT NULL, user_id TEXT NOT NULL,
    is_favorite INTEGER, is_collapsed INTEGER, view_style TEXT, order_key TEXT,
    rev INTEGER NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (project_id, user_id)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS project_prefs_user ON project_prefs (user_id, rev)');
  if (!hadPrefs) {
    // Tot nu toe zagen de leden de favoriet, de inklapstand, de weergave en de volgorde van het project zelf. Een nieuwe versie van
    // elk gedeeld project laat hun apparaten de eigen waarden ophalen (geen favoriet, niet ingeklapt, tot ze zelf iets kiezen).
    const shared = (db.prepare('SELECT project_id FROM project_members WHERE is_deleted = 0 GROUP BY project_id HAVING COUNT(*) > 1').all() as { project_id: string }[])
      .map((r) => r.project_id);
    if (shared.length > 0) {
      const rev = Number((db.prepare("SELECT value FROM meta WHERE key = 'rev'").get() as { value: string }).value) + 1;
      db.prepare("UPDATE meta SET value = ? WHERE key = 'rev'").run(String(rev));
      for (let i = 0; i < shared.length; i += 500) {
        const part = shared.slice(i, i + 500);
        db.prepare(`UPDATE projects SET rev = ? WHERE id IN (${part.map(() => '?').join(', ')})`).run(rev, ...part);
      }
    }
  }
  // Uitnodigen via een link (invites.ts): alleen de hash van het token. Geen entiteit, geen sync.
  db.exec(`CREATE TABLE IF NOT EXISTS project_invites (
    id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL, role TEXT NOT NULL,
    created_by TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, uses INTEGER NOT NULL DEFAULT 0
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS project_invites_project ON project_invites (project_id)');
  db.exec('CREATE INDEX IF NOT EXISTS tasks_project ON tasks (project_id, is_deleted)');
  // De volgordesleutel van een nieuwe rij is "de hoogste van de lijst + 1" (nextKey in sync.ts). Met deze indexen is dat een
  // opzoeking in plaats van een scan van alle taken van het project, waardoor toevoegen niet langzamer wordt naarmate een lijst groeit.
  db.exec('CREATE INDEX IF NOT EXISTS tasks_order ON tasks (project_id, section_id, parent_id, is_deleted, order_key)');
  db.exec('CREATE INDEX IF NOT EXISTS sections_order ON sections (project_id, is_deleted, order_key)');
  db.exec('CREATE INDEX IF NOT EXISTS labels_order ON labels (owner_id, is_deleted, order_key)');
  db.exec('CREATE INDEX IF NOT EXISTS filters_order ON filters (owner_id, is_deleted, order_key)');
  db.exec('CREATE INDEX IF NOT EXISTS tasks_creator ON tasks (creator_id, is_deleted)'); // voor de limiet per gebruiker
  db.exec('CREATE INDEX IF NOT EXISTS comments_project ON comments (project_id, is_deleted)');
  db.exec('CREATE INDEX IF NOT EXISTS tasks_parent ON tasks (parent_id)');
  db.exec('CREATE INDEX IF NOT EXISTS comments_task ON comments (task_id)');
  db.exec('CREATE INDEX IF NOT EXISTS attachments_task ON attachments (task_id, is_deleted)');
  db.exec('CREATE INDEX IF NOT EXISTS attachments_project ON attachments (project_id, is_deleted)');
  db.exec('CREATE INDEX IF NOT EXISTS reminders_task ON reminders (task_id)');
  db.exec('CREATE INDEX IF NOT EXISTS reminders_owner ON reminders (owner_id)');
  db.exec('CREATE INDEX IF NOT EXISTS reminders_place ON reminders (place_id)');
  db.exec('CREATE INDEX IF NOT EXISTS places_owner ON places (owner_id, is_deleted)');
  db.exec('CREATE INDEX IF NOT EXISTS notes_owner ON notes (owner_id, is_deleted)');
  db.exec('CREATE INDEX IF NOT EXISTS alerts_owner ON alerts (owner_id, is_deleted)'); // losse herinneringen (versie 12)
  db.exec('CREATE INDEX IF NOT EXISTS note_files_note ON note_files (note_id, is_deleted)');
  db.exec('CREATE INDEX IF NOT EXISTS note_files_owner ON note_files (owner_id)');
  db.exec('CREATE INDEX IF NOT EXISTS note_shares_note ON note_shares (note_id, is_deleted)');
  db.exec('CREATE INDEX IF NOT EXISTS note_shares_user ON note_shares (user_id, is_deleted)');
  // versies van notities (noteHistory.ts): geen gesynchroniseerde rijen, alleen voor het venster "Versiegeschiedenis"
  db.exec(`CREATE TABLE IF NOT EXISTS note_revisions (
    id TEXT PRIMARY KEY, note_id TEXT NOT NULL, owner_id TEXT NOT NULL, author_id TEXT, title TEXT NOT NULL, content TEXT NOT NULL,
    cause TEXT NOT NULL, saved_at TEXT NOT NULL, created_at TEXT NOT NULL, seq INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS note_revisions_note ON note_revisions (note_id, seq)');
  db.exec('CREATE INDEX IF NOT EXISTS labels_owner ON labels (owner_id)');
  db.exec('CREATE INDEX IF NOT EXISTS filters_owner ON filters (owner_id)');
  db.exec('CREATE INDEX IF NOT EXISTS members_user ON project_members (user_id, is_deleted)');
  db.exec('CREATE INDEX IF NOT EXISTS members_project ON project_members (project_id)');
  db.exec('CREATE INDEX IF NOT EXISTS settings_owner ON user_settings (owner_id)');
  // Meldingen bij samenwerken (versie 6; zie notify.ts). Opmerkingen van vóór de vermeldingen krijgen een lege lijst.
  db.exec("UPDATE comments SET mentions = '[]' WHERE mentions IS NULL");
  db.exec('CREATE INDEX IF NOT EXISTS notifications_owner ON notifications (owner_id, is_deleted, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS notifications_task ON notifications (task_id)');
  db.exec('CREATE INDEX IF NOT EXISTS notifications_comment ON notifications (comment_id)');
  db.exec('CREATE INDEX IF NOT EXISTS notifications_age ON notifications (is_deleted, created_at)');
  // Welke nieuwe meldingen nog als pushbericht naar de browsers van de ontvanger moeten (zie push.ts).
  db.exec('CREATE TABLE IF NOT EXISTS notification_outbox (notification_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL)');
  // Het activiteitenlogboek per project (versie 7; zie activity.ts). Geen entiteit: het gaat niet mee in de sync. `seq` is de cursor.
  db.exec(`CREATE TABLE IF NOT EXISTS activity (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, at TEXT NOT NULL, actor_id TEXT, kind TEXT NOT NULL,
    task_id TEXT, section_id TEXT, comment_id TEXT, attachment_id TEXT, user_id TEXT, title TEXT, extra TEXT
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS activity_project ON activity (project_id, seq)');
  db.exec('CREATE INDEX IF NOT EXISTS activity_at ON activity (at)');
  // het productiviteitsoverzicht (stats.ts) zoekt de eigen afvinkingen over alle projecten: per persoon, soort en tijdstip
  db.exec('CREATE INDEX IF NOT EXISTS activity_actor ON activity (actor_id, kind, at)');
  db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(SCHEMA_VERSION));
}

/** Voegt een (optionele) kolom toe aan een vaste tabel als die er nog niet is: een database uit een eerdere versie. */
function addColumnIfMissing(db: DatabaseSync, table: string, col: string, type: string): void {
  if ((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === col)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
}

/** Een database uit een eerdere versie mist kolommen die later bij een entiteit zijn gekomen: die voegen we toe. */
function addMissingColumns(db: DatabaseSync, e: Entity): void {
  const have = new Set((db.prepare(`PRAGMA table_info(${e.table})`).all() as { name: string }[]).map((c) => c.name));
  for (const c of e.cols) {
    if (have.has(c.name)) continue;
    // ALTER TABLE kan geen kolom zonder standaardwaarde als NOT NULL toevoegen; nieuwe kolommen zijn dus altijd optioneel.
    if (c.required) throw new Error(`kolom ${e.table}.${c.name} is verplicht en ontbreekt in de database; migratie nodig`);
    db.exec(`ALTER TABLE ${e.table} ADD COLUMN ${c.name} ${SQL_TYPE[c.type]}`);
  }
}

/** Rij uit SQLite naar de vorm van de API (booleans, JSON uitgepakt). */
export function toApi(e: Entity, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { id: row.id };
  for (const c of e.cols) {
    const v = row[c.name];
    out[c.name] = v === null || v === undefined ? null : c.type === 'bool' ? v === 1 : c.type === 'json' ? JSON.parse(v as string) : v;
  }
  out.is_deleted = row.is_deleted === 1;
  out.created_at = row.created_at;
  out.updated_at = row.updated_at;
  return out;
}
