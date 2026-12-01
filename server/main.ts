// HTTP-laag: de API, GET /health en de bestanden van de web-app.
// Zero dependencies. Zet er voor gebruik buiten je eigen netwerk een reverse proxy met TLS voor.
//
// Starten:    TODO_ADMIN_USER=anna TODO_ADMIN_PASSWORD='…' node server/main.ts      (bij de allereerste start)
// Accounts:   node server/main.ts user add|passwd|list|enable|disable …              (zie README)
//
// Eindpunten (alles behalve /health en login vraagt "Authorization: Bearer <sessietoken>"):
//   POST /api/v1/auth/login               {username, password, device_name} -> {token, me}, of met tweestapsverificatie
//                                         -> {two_factor_required: true, challenge}; dan POST /api/v1/auth/login/2fa {challenge, code}
//   POST /api/v1/auth/logout              trekt de sessie van dit apparaat in
//   GET  /api/v1/auth/me                  -> {me}
//   POST /api/v1/auth/password            {current_password, new_password}
//   GET  /api/v1/auth/account/delete           -> {can_delete, shared_projects, last_admin}   POST {password, code?}: je account weg (accountDelete.ts)
//   GET  /api/v1/auth/sessions            -> {sessions, policy}   POST /api/v1/auth/sessions/revoke {id}, /sessions/revoke-others
//   GET  /api/v1/auth/2fa                 -> {enabled, …}    POST /api/v1/auth/2fa/setup, /enable, /disable, /recovery-codes
//   GET  /api/v1/auth/methods             -> {password, sso}  hoe je kunt inloggen (zonder aanmelding)
//   POST /api/v1/auth/oidc/start          inloggen of koppelen via OIDC (zie sso.ts); GET /oidc/authorize, /oidc/callback (de browser)
//   POST /api/v1/auth/login/handoff       {code, binding} -> {token, me}: de eenmalige code na de terugkeer van de provider
//   GET  /api/v1/auth/oidc/link           -> {enabled, linked, …}   POST /api/v1/auth/oidc/unlink
//   GET  /api/v1/auth/pair-code           -> {password, code}  wat nodig is voor een koppelcode   POST {password?, code?} -> {code}
//   POST /api/v1/auth/pair                {code, device_name} -> {token, me}: een apparaat (de browserextensie) koppelen (zie pairing.ts)
//   POST /api/v1/sync                     de sync (zie sync.ts)
//   POST /api/v1/quick-add                {text, project_id?, uuid, typed_at, tz, …} -> {task, preview}: snel toevoegen (zie quickadd.ts)
//   GET  /api/v1/events                   server-sent events: "sync_needed" zodra er iets veranderde
//   GET  /api/v1/admin/users              (beheerder)   POST /api/v1/admin/users, /update, /password, /2fa-reset
//   GET  /api/v1/projects/{id}/invites    (eigenaar) uitnodigingslinks; POST {role, days} -> {…, token}; DELETE …/invites/{inviteId} (invites.ts)
//   GET  /api/v1/invites/{token}          wat de link is; POST /api/v1/invites/{token}/accept: lid worden
//   GET  /api/v1/version                  -> {version, latest, update_available, checked_at, enabled}: een nieuwere release op GitHub (updateCheck.ts)
//   GET  /api/v1/app/android              de APK van de versie van deze server, voor het stille bijwerken van de Android-app (updateCheck.ts)
//   GET  /api/v1/admin/backup             (beheerder) -> {download, auto}: downloaden en de automatische back-ups (autoBackup.ts)
//   POST /api/v1/admin/backup             (beheerder) {password, code?} -> {ticket}; GET /api/v1/admin/backup/download?ticket=… het archief
//   GET  /api/v1/push/key                 de publieke sleutel om meldingen in de browser aan te zetten
//   POST /api/v1/push/subscribe           {endpoint, keys, lang}   POST /api/v1/push/unsubscribe {endpoint}
//   GET  /api/v1/push/subscriptions       eigen apparaten met meldingen   POST /api/v1/push/test   proefmelding
//   POST /api/v1/push/action              {token}  een knop uit een melding (zonder aanmelding; het token is het bewijs)
//   POST /api/v1/attachments?id=…&task_id=…   het bestand als body (zie attachments.ts)   GET /api/v1/attachments/<id>   het bestand
//   GET  /api/v1/attachments/limits       -> grootste bestand, ruimte van de gebruiker, bijlagen per taak

import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createSchema, SCHEMA_VERSION } from './schema.ts';
import { audienceSince, currentRev, handleSync, SyncError } from './sync.ts';
import { accountBlockers, deleteAccount, isBlocked } from './accountDelete.ts';
import { LIMITS } from './limits.ts';
import { listActivity } from './activity.ts';
import { getRevision, listRevisions } from './noteHistory.ts';
import { myStats, recurringCompletions } from './stats.ts';
import { QUICK_ADD_VERSION, QuickAddLimiter, quickAdd } from './quickadd.ts';
import {
  consumeRecoveryCode, consumeStep, countUsers, createSession, createUser, DEFAULT_SESSION_POLICY, describeDevice, disableTwoFactor, enableTwoFactor,
  findSession, getTwoFactor, getUserById, getUserByName, hashPassword, hasTwoFactor, listSessions, listUsers, LoginLimiter, pruneSessions, publicMe,
  replaceRecoveryCodes, revokeSession, revokeSessions, sessionValid, setPasswordHash, setPendingSecret, updateUser, validatePassword, verifyAgainstDummy, verifyPassword,
} from './users.ts';
import type { DeviceKind, SessionPolicy, UserRow } from './users.ts';
import { cleanCode, cleanRecoveryCode, createSecretBox, matchStep, newRecoveryCodes, newSecret, otpauthUri, base32Encode } from './totp.ts';
import { createBackupArchive, removeStaleTemp } from './backupArchive.ts';
import { autoBackupConfig, createAutoBackup } from './autoBackup.ts';
import { acceptInvite, createInvite, InviteError, listInvites, previewInvite, revokeInvite } from './invites.ts';
import { createApkSource, createUpdateCheck, serverVersion, updateCheckEnabled } from './updateCheck.ts';
import type { ApkSource, UpdateCheck } from './updateCheck.ts';
import type { AutoBackup } from './autoBackup.ts';
import { createOidcClient, oidcConfigFrom } from './oidc.ts';
import type { OidcClient } from './oidc.ts';
import { createLoginCode, createSso, EMERGENCY_MS, hasPassword } from './sso.ts';
import type { Sso } from './sso.ts';
import { createPairing } from './pairing.ts';
import { createPush } from './push.ts';
import type { Push } from './push.ts';
import { createAttachments } from './attachments.ts';
import type { Attachments } from './attachments.ts';

const MAX_BODY = 1024 * 1024; // 1 MiB
const DRAIN_LIMIT = 16 * MAX_BODY; // tot hier lezen we een te groot verzoek weg om netjes te kunnen antwoorden
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const DEFAULT_CLIENT_DIR = fileURLToPath(new URL('../client/', import.meta.url));
const DEFAULT_SHARED_DIR = fileURLToPath(new URL('../shared/', import.meta.url));

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};
// Alleen eigen bronnen: geen inline scripts of stijlen, geen externe verbindingen, niet in een frame te laden.
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob:", "media-src 'self' blob:", "connect-src 'self'",
  "manifest-src 'self'", "worker-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');
const SAFE_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._~-]*$/;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

export interface AppOptions {
  db: DatabaseSync;
  /** Optioneel: exacte oorsprong die via CORS mag aanroepen (bijvoorbeeld een app-schil op een ander adres). */
  corsOrigin?: string;
  /** Map met de web-app; `null` schakelt het serveren van bestanden uit (alleen API). */
  clientDir?: string | null;
  /** Map met de modules die server en client delen; bereikbaar onder /shared/. */
  sharedDir?: string;
  /**
   * Alleen aanzetten achter een eigen reverse proxy: dan telt het adres uit X-Forwarded-For. `true` of 1 = de laatste waarde (de
   * proxy die direct voor Tickory staat); een getal N = de N-de van achteren, voor N proxy's achter elkaar (bijvoorbeeld een CDN
   * en nginx: 2). Bij te weinig waarden telt het adres van de verbinding zelf.
   */
  trustProxy?: boolean | number;
  /** Voor tests: eigen beperking van inlogpogingen. */
  limiter?: LoginLimiter;
  /** Voor tests: eigen beperking van pogingen het huidige wachtwoord te raden bij een wachtwoordwijziging. */
  passwordLimiter?: LoginLimiter;
  /** Meldingen in de browser (Web Push). Zonder: de eindpunten onder /api/v1/push/ bestaan niet. */
  push?: Push | null;
  /** Hoe vaak de server kijkt welke herinneringen aan de beurt zijn; 0 = niet vanzelf (tests roepen `push.tick()` zelf aan). */
  pushIntervalMs?: number;
  /** Bijlagen (bestanden bij taken). Zonder: de eindpunten onder /api/v1/attachments bestaan niet en een bijlage toevoegen lukt niet. */
  attachments?: Attachments | null;
  /** Hoe vaak de server oude uploads en bestanden van verwijderde bijlagen opruimt; 0 = niet vanzelf (tests roepen `attachments.sweep()` aan). */
  attachmentSweepMs?: number;
  /** Wanneer sessies verlopen (SESSION_IDLE_DAYS, SESSION_MAX_DAYS); standaard 90 dagen zonder gebruik en hooguit 365 dagen. */
  sessionPolicy?: SessionPolicy;
  /** Hoe vaak verlopen sessies worden opgeruimd; 0 = niet vanzelf. Standaard elk uur. */
  sessionSweepMs?: number;
  /**
   * De sleutel (32 bytes) waarmee de geheimen van tweestapsverificatie versleuteld worden en de herstelcodes gehasht. De server
   * leest hem uit een bestand buiten de database (zie loadSecretKey). Zonder: een willekeurige sleutel die met het proces verdwijnt (tests).
   */
  secretKey?: Uint8Array;
  /** Voor tests: eigen beperking van pogingen een code van tweestapsverificatie te raden. */
  codeLimiter?: LoginLimiter;
  /** Back-ups downloaden: de map voor de tijdelijke kopie van de database en de map met bijlagen. `null` zet het uit. */
  backup?: { tmpDir: string; attachmentsDir?: string | null } | null;
  /** Automatische back-ups (autoBackup.ts): de server maakt elke dag zelf een kopie. Zonder: uit. */
  autoBackup?: AutoBackup | null;
  /** Hoe vaak de server kijkt of de automatische back-up van vandaag er al is; 0 = niet vanzelf. Standaard elke vijf minuten. */
  autoBackupCheckMs?: number;
  /** Kijken of er een nieuwere release op GitHub staat (updateCheck.ts). Zonder: uit. */
  updateCheck?: UpdateCheck | null;
  /** Hoe vaak; 0 = niet vanzelf. Standaard twee keer per dag (de eerste keer kort na het starten). */
  updateCheckMs?: number;
  /** De APK van deze versie voor de Android-app (GET /api/v1/app/android, updateCheck.ts). Zonder: de app werkt zichzelf niet bij. */
  apkSource?: ApkSource | null;
  /** Voor tests: de klok (milliseconden) voor sessies, codes en downloadbewijzen. */
  clock?: () => number;
  /** Waar logregels van beheer en beveiliging heen gaan (standaard de console). Er komen nooit geheimen, codes of tokens in. */
  log?: (line: string) => void;
  /** Inloggen via OpenID Connect (zie oidc.ts en sso.ts); zonder staat het uit. */
  oidc?: OidcClient | null;
  /** Voor tests: eigen beperking van pogingen via OIDC (begin, terugkeer en het inwisselen van de code, per adres). */
  ssoLimiter?: LoginLimiter;
  /** Voor tests: eigen beperking van het inwisselen van koppelcodes (per adres). */
  pairLimiter?: LoginLimiter;
  /** Voor tests: eigen beperking van snel toevoegen (per gebruiker per minuut). */
  quickAddLimiter?: QuickAddLimiter;
}

/** Hoe lang de tweede inlogstap (de code) na het wachtwoord mag duren, en hoe vaak je daarin mag proberen. */
const CHALLENGE_MS = 5 * 60_000;
const CHALLENGE_ATTEMPTS = 5;
/** Hoe lang een nieuw, nog niet bevestigd geheim geldt. */
const PENDING_MS = 15 * 60_000;
/** Een downloadbewijs voor een back-up: eenmalig en een minuut geldig. Hooguit 5 back-ups per beheerder per uur, één tegelijk. */
const TICKET_MS = 60_000;
const BACKUPS_PER_HOUR = 5;
/** Een account zonder wachtwoord (SSO) bevestigt een gevoelige stap met een aanmelding van hooguit zo lang geleden. */
const FRESH_LOGIN_MS = 15 * 60_000;
/** Zoveel keer per tien minuten mag iemand een uitnodigingslink bekijken of aannemen. */
const INVITE_TRIES = 30;

export interface App {
  server: Server;
  close: () => Promise<void>;
}

/** Vertaalt een URL-pad naar een bestand binnen de toegestane mappen, of null als het pad niet mag. */
export function resolveStatic(pathname: string, clientDir: string, sharedDir: string): { file: string; type: string } | null {
  let p: string;
  try {
    p = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (p === '/') p = '/index.html';
  if (!p.startsWith('/') || p.includes('\\') || p.includes('\0')) return null;
  const segments = p.split('/').slice(1);
  // geen lege stukken, geen "..", geen verborgen bestanden, geen vreemde tekens (dubbele punt, spaties) en geen Windows-apparaatnamen
  if (segments.length === 0 || !segments.every((s) => SAFE_SEGMENT.test(s) && !s.includes('..') && !WINDOWS_DEVICE.test(s.split('.')[0]))) return null;
  const name = segments[segments.length - 1];
  if (/\.test\.[a-z]+$/i.test(name)) return null; // ook met andere hoofdletters: op Windows en macOS is "AUTH.TEST.JS" hetzelfde bestand
  const type = MIME[extname(name).toLowerCase()];
  if (!type) return null;
  const shared = segments[0] === 'shared';
  const root = resolve(shared ? sharedDir : clientDir);
  const rest = shared ? segments.slice(1) : segments;
  if (rest.length === 0) return null;
  const file = resolve(root, ...rest);
  if (!file.startsWith(root + sep)) return null;
  return { file, type };
}

/**
 * Het antwoord voor een bestand van de web-app: status, headers en inhoud. Geeft null als het pad niet bestaat of niet mag.
 * Los van de socket gehouden, zodat tests precies zien wat de server verstuurt (een lokaal netwerkfilter zoals
 * AdGuard kan headers en pagina's onderweg herschrijven).
 */
export async function staticResponse(
  pathname: string, clientDir: string, sharedDir: string, ifNoneMatch: string | null = null,
): Promise<{ status: number; headers: Record<string, string | number>; body?: Buffer } | null> {
  const target = resolveStatic(pathname, clientDir, sharedDir);
  if (!target) return null;
  let content: Buffer;
  try {
    content = await readFile(target.file);
  } catch {
    return null;
  }
  const etag = `"${createHash('sha1').update(content).digest('hex').slice(0, 20)}"`;
  const headers: Record<string, string | number> = {
    'Content-Type': target.type,
    'Cache-Control': 'no-cache', // altijd hercontroleren; met de ETag kost dat bijna niets
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': CSP,
    'X-Frame-Options': 'DENY',
  };
  if (ifNoneMatch === etag) return { status: 304, headers };
  return { status: 200, headers: { ...headers, 'Content-Length': content.length }, body: content };
}

/**
 * TRUST_PROXY: het aantal reverse proxy's voor Tickory. `1` (of `true`) = één proxy, `2` = twee achter elkaar (bijvoorbeeld een CDN
 * en nginx), `0`, leeg of iets anders = geen proxy (het adres van de verbinding telt). Hooguit 10.
 */
export function trustProxyFrom(raw: string | undefined): boolean | number {
  const text = (raw ?? '').trim().toLowerCase();
  if (text === 'true') return 1;
  const n = Number(text);
  return text !== '' && Number.isInteger(n) && n > 0 ? Math.min(n, 10) : false;
}

const STATUS_FOR: Record<string, number> = {
  UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404, TIMEOUT: 408, LENGTH_REQUIRED: 411, TOO_LARGE: 413, LIMIT_REACHED: 409, ABORTED: 400, STORAGE_FULL: 507, TOO_MANY_ATTEMPTS: 429, TOO_MANY_CONNECTIONS: 429, BUSY: 503, DUPLICATE: 409, CONFLICT: 409,
  TOO_MANY_REQUESTS: 429,
};

interface Caller { user: UserRow; sessionId: string }
interface Stream { res: ServerResponse; userId: string; sessionId: string }

export function createApp(opts: AppOptions): App {
  const db = opts.db;
  const streams = new Set<Stream>();
  const limiter = opts.limiter ?? new LoginLimiter();
  // eigen tellers voor het raden van het huidige wachtwoord bij een wachtwoordwijziging (met een geldig token), strenger dan inloggen
  const passwordLimiter = opts.passwordLimiter ?? new LoginLimiter({ pair: 5, ip: 20, user: 20 }, limiter.windowMs, limiter.now);
  const clientDir = opts.clientDir === undefined ? DEFAULT_CLIENT_DIR : opts.clientDir;
  const sharedDir = opts.sharedDir ?? DEFAULT_SHARED_DIR;
  const cors: Record<string, string> = opts.corsOrigin ? { 'Access-Control-Allow-Origin': opts.corsOrigin, Vary: 'Origin' } : {};
  const push = opts.push ?? null;
  const pushInterval = opts.pushIntervalMs ?? 20_000;
  const pushTimer = push && pushInterval > 0
    ? setInterval(() => { push.tick().catch((err) => console.error('meldingen versturen mislukt', err)); }, pushInterval)
    : null;
  pushTimer?.unref(); // de klok houdt het proces niet in leven
  const attachments = opts.attachments ?? null;
  const sweepMs = opts.attachmentSweepMs ?? 10 * 60_000;
  const sweepTimer = attachments && sweepMs > 0
    ? setInterval(() => { try { attachments.sweep(); } catch (err) { console.error('bijlagen opruimen mislukt', err); } }, sweepMs)
    : null;
  sweepTimer?.unref();
  const clock = opts.clock ?? Date.now;
  const log = opts.log ?? ((line: string) => console.log(line));
  const policy = opts.sessionPolicy ?? DEFAULT_SESSION_POLICY;
  const box = createSecretBox(opts.secretKey ?? randomBytes(32));
  // eigen tellers voor codes van tweestapsverificatie: per naam en adres 5, per adres 20, per naam 10, per kwartier
  const codeLimiter = opts.codeLimiter ?? new LoginLimiter({ pair: 5, ip: 20, user: 10 }, limiter.windowMs, limiter.now);
  const quickAddLimiter = opts.quickAddLimiter ?? new QuickAddLimiter();
  const backup = opts.backup === null ? null : { tmpDir: opts.backup?.tmpDir ?? tmpdir(), attachmentsDir: opts.backup?.attachmentsDir ?? attachments?.dir ?? null };
  if (backup) removeStaleTemp(backup.tmpDir);
  // automatische back-ups: kort na het starten (een gemiste kopie inhalen) en daarna elke paar minuten kijken
  const autoBackup = opts.autoBackup ?? null;
  const autoMs = opts.autoBackupCheckMs ?? 5 * 60_000;
  const autoTick = () => { autoBackup?.tick().catch((err) => console.error('automatische back-up mislukt', err)); };
  const autoTimer = autoBackup && autoMs > 0 ? setInterval(autoTick, autoMs) : null;
  autoTimer?.unref();
  const autoFirst = autoBackup && autoMs > 0 ? setTimeout(autoTick, Math.min(autoMs, 15_000)) : null;
  autoFirst?.unref();
  // een nieuwere release op GitHub: kort na het starten en daarna twee keer per dag kijken
  const updateCheck = opts.updateCheck ?? null;
  const updateMs = opts.updateCheckMs ?? 12 * 3_600_000;
  const updateTimer = updateCheck && updateMs > 0 ? setInterval(() => { updateCheck.check().catch(() => {}); }, updateMs) : null;
  updateTimer?.unref();
  const updateFirst = updateCheck && updateMs > 0 ? setTimeout(() => { updateCheck.check().catch(() => {}); }, Math.min(updateMs, 30_000)) : null;
  updateFirst?.unref();
  const apkSource = opts.apkSource ?? null;
  /** De tweede inlogstap, per (gehasht) tussentoken. Alleen in het geheugen: een herstart betekent opnieuw het wachtwoord intypen. */
  const challenges = new Map<string, { userId: string; device: string; kind: DeviceKind; remember: boolean; expires: number; attempts: number }>();
  /** Downloadbewijzen voor een back-up, per (gehasht) bewijs. */
  const tickets = new Map<string, { userId: string; sessionId: string; expires: number }>();
  const backupsByUser = new Map<string, number[]>();
  /** Pogingen een uitnodigingslink te bekijken of aan te nemen, per gebruiker (zie invites.ts). */
  const inviteTries = new Map<string, number[]>();
  let backupRunning = false;
  const hashToken = (s: string): string => createHash('sha256').update(s).digest('hex');
  const forget = (map: Map<string, { expires: number }>, max: number): void => {
    for (const [k, v] of map) if (v.expires <= clock()) map.delete(k);
    while (map.size > max) map.delete(map.keys().next().value!); // de oudste eerst
  };
  /** Inloggen via OIDC (sso.ts); wordt verderop gemaakt, als de controles van wachtwoord en code bestaan. */
  let sso: Sso | null = null;
  const sweepSessions = (): void => {
    try {
      pruneSessions(db, policy, clock());
      sso?.sweep();
    } catch (err) {
      console.error('sessies opruimen mislukt', err);
    }
    forget(challenges, 10_000);
    forget(tickets, 1_000);
  };
  sweepSessions();
  const sessionSweepMs = opts.sessionSweepMs ?? 60 * 60_000;
  const sessionTimer = sessionSweepMs > 0 ? setInterval(sweepSessions, sessionSweepMs) : null;
  sessionTimer?.unref();

  const authenticate = (req: IncomingMessage): Caller | null => {
    const header = req.headers.authorization;
    const given = header?.startsWith('Bearer ') ? header.slice(7) : '';
    const found = given ? findSession(db, given, clock(), policy) : null;
    return found && { user: found.user, sessionId: found.sessionId };
  };

  const clientIp = (req: IncomingMessage): string => {
    const hops = opts.trustProxy === true ? 1 : typeof opts.trustProxy === 'number' && Number.isInteger(opts.trustProxy) ? opts.trustProxy : 0;
    if (hops > 0) {
      const fwd = req.headers['x-forwarded-for'];
      const list = (Array.isArray(fwd) ? fwd.join(',') : fwd ?? '').split(',');
      // de N-de van achteren: wat vóór de eerste vertrouwde proxy staat, kan de bezoeker zelf verzinnen
      const given = list[list.length - hops]?.trim();
      if (given) return given;
    }
    return req.socket.remoteAddress ?? 'onbekend';
  };

  const send = (res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void => {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extra,
      ...cors,
    });
    res.end(text);
  };

  const readBody = (req: IncomingMessage): Promise<string> =>
    new Promise((resolveBody, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      const tooLarge = () => new SyncError('TOO_LARGE', 'verzoek is te groot');
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size <= MAX_BODY) {
          chunks.push(c);
          return;
        }
        // Te groot: de rest lezen we weg zonder te bewaren en we antwoorden pas aan het eind. Antwoorden terwijl de
        // afzender nog verstuurt, geeft bij de afzender vaak een verbroken verbinding in plaats van een nette 413.
        chunks.length = 0;
        if (size > DRAIN_LIMIT) {
          reject(tooLarge());
          req.destroy(); // zoveel lezen we niet weg
        }
      });
      req.on('end', () => (size > MAX_BODY ? reject(tooLarge()) : resolveBody(Buffer.concat(chunks).toString('utf8'))));
      req.on('error', reject);
    });

  const readJson = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    const raw = await readBody(req);
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new SyncError('INVALID_REQUEST', 'geen geldige JSON');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new SyncError('INVALID_REQUEST', 'verzoek moet een JSON-object zijn');
    return payload as Record<string, unknown>;
  };

  /**
   * Meldt `audience` (de gebruikers die iets van de wijziging zien, zie audienceSince) dat ze moeten synchroniseren. Het signaal
   * draagt geen versienummer: dat telt over alle gebruikers samen en zou verraden hoeveel anderen doen. Alleen de apparaten van
   * de gebruiker die de wijziging deed krijgen het id van de client mee, zodat die zijn eigen wijziging negeert.
   */
  const broadcast = (actorId: string | null, clientId: string | null, audience: Set<string>): void => {
    const own = `event: sync_needed\ndata: ${JSON.stringify({ client_id: clientId })}\n\n`;
    const other = 'event: sync_needed\ndata: {}\n\n';
    for (const s of streams) {
      if (audience.has(s.userId)) s.res.write(s.userId === actorId ? own : other);
    }
  };

  /** Sluit de live-verbindingen van een gebruiker (of één sessie), bijvoorbeeld na uitloggen of blokkeren. */
  const closeStreams = (userId: string, sessionId?: string): void => {
    for (const s of [...streams]) {
      if (s.userId === userId && (!sessionId || s.sessionId === sessionId)) {
        s.res.end();
        streams.delete(s);
      }
    }
  };

  const serveStatic = async (req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
    const ifNoneMatch = typeof req.headers['if-none-match'] === 'string' ? req.headers['if-none-match'] : null;
    const out = clientDir === null ? null : await staticResponse(pathname, clientDir, sharedDir, ifNoneMatch);
    if (!out) return send(res, 404, { error_code: 'NOT_FOUND', error: 'onbekend pad' });
    res.writeHead(out.status, out.headers);
    res.end(req.method === 'HEAD' ? undefined : out.body);
  };

  // ---------- inloggen en account ----------

  const login = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson(req);
    const username = typeof body.username === 'string' ? body.username.slice(0, 200) : '';
    const password = typeof body.password === 'string' ? body.password.slice(0, 1000) : '';
    const device = typeof body.device_name === 'string' ? body.device_name : '';
    // "Onthoud mij" uit (remember: false): een sessie die na twaalf uur zonder gebruik verloopt (users.ts, SHORT_IDLE_MS)
    const remember = body.remember !== false;
    // De poging wordt geteld vóórdat het wachtwoord wordt gecontroleerd. Dat controleren is asynchroon en duurt even; tellen
    // erna liet honderden gelijktijdige pogingen door de beperking voordat de eerste was geteld.
    const { wait, attempt } = limiter.begin(username, clientIp(req));
    if (!attempt) {
      return send(res, 429, { error_code: 'TOO_MANY_ATTEMPTS', error: `te veel mislukte pogingen; probeer het over ${Math.ceil(wait / 60)} minuut of langer opnieuw` }, { 'Retry-After': String(wait) });
    }
    let user: ReturnType<typeof getUserByName> = undefined;
    let valid = false;
    try {
      user = username ? getUserByName(db, username) : undefined;
      // Een account zonder wachtwoord (gemaakt via SSO) kost evenveel rekentijd als een onbekende naam: de tijd verraadt niets.
      valid = user && hasPassword(user.password_hash) ? await verifyPassword(password, user.password_hash) : (await verifyAgainstDummy(password), false);
    } catch (err) {
      limiter.cancel(attempt); // de server was druk (BUSY) of er ging iets mis: dat is niet de schuld van de bezoeker
      throw err;
    }
    if (!user || !valid || user.is_disabled) {
      // Dezelfde melding voor onbekende gebruiker, fout wachtwoord en geblokkeerd account. De poging blijft geteld.
      return send(res, 401, { error_code: 'INVALID_CREDENTIALS', error: 'gebruikersnaam of wachtwoord klopt niet' });
    }
    limiter.succeed(attempt);
    const kind = describeDevice(req);
    if (hasTwoFactor(db, user.id)) {
      // Het wachtwoord klopt; nu nog de code. Het tussentoken geeft alleen toegang tot die tweede stap, en alleen even.
      const challenge = `tkc_${randomBytes(32).toString('base64url')}`;
      challenges.set(hashToken(challenge), { userId: user.id, device, kind, remember, expires: clock() + CHALLENGE_MS, attempts: 0 });
      forget(challenges, 10_000);
      return send(res, 200, { two_factor_required: true, challenge, expires_in: CHALLENGE_MS / 1000 });
    }
    const { token, id } = createSession(db, user.id, device, kind, { remember });
    send(res, 200, { token, session_id: id, me: publicMe(user) });
  };

  const tooMany = (res: ServerResponse, wait: number): void =>
    send(res, 429, { error_code: 'TOO_MANY_ATTEMPTS', error: `te veel mislukte pogingen; probeer het over ${Math.ceil(wait / 60)} minuut of langer opnieuw` }, { 'Retry-After': String(wait) });

  /**
   * Controleert het wachtwoord van de aangemelde gebruiker opnieuw (voor iets gevoeligs: wachtwoord wijzigen, tweestapsverificatie,
   * een back-up). Het raden ervan kan met een gestolen sessietoken ook zonder in te loggen: een eigen, strengere beperking.
   * Stuurt zelf het foutantwoord en geeft dan false.
   */
  const confirmPassword = async (req: IncomingMessage, res: ServerResponse, caller: Caller, given: unknown, wrongText = 'het wachtwoord klopt niet'): Promise<boolean> => {
    const { wait, attempt } = passwordLimiter.begin(caller.user.username, clientIp(req));
    if (!attempt) {
      tooMany(res, wait);
      return false;
    }
    let correct = false;
    try {
      const current = getUserByName(db, caller.user.username);
      // Een account zonder wachtwoord (gemaakt via SSO) kan geen wachtwoord geven: dan is een verse aanmelding bij de inlogdienst
      // (in het afgelopen kwartier) het bewijs, zoals bij koppelen en de koppelcode. Anders kon zo iemand nooit zijn account
      // verwijderen of een back-up maken.
      if (current && !hasPassword(current.password_hash)) {
        const session = db.prepare('SELECT created_at FROM sessions WHERE id = ?').get(caller.sessionId) as { created_at?: string } | undefined;
        const fresh = Boolean(session?.created_at) && clock() - Date.parse(session!.created_at!) < FRESH_LOGIN_MS;
        passwordLimiter.cancel(attempt);
        if (!fresh) send(res, 403, { error_code: 'REAUTH_REQUIRED', error: 'je account heeft geen wachtwoord: log opnieuw in via SSO en probeer het binnen een kwartier nog eens' });
        return fresh;
      }
      correct = Boolean(current) && typeof given === 'string' && (await verifyPassword(given.slice(0, 1000), current!.password_hash));
    } catch (err) {
      passwordLimiter.cancel(attempt);
      throw err;
    }
    if (!correct) {
      send(res, 403, { error_code: 'FORBIDDEN', error: wrongText });
      return false;
    }
    passwordLimiter.succeed(attempt);
    return true;
  };

  /**
   * Klopt de code (6 cijfers uit de app, of een herstelcode) voor deze gebruiker? Een gebruikte code (of herstelcode) is daarna
   * verbruikt. Geeft 'totp', 'recovery' of null.
   */
  const verifySecondFactor = (userId: string, input: unknown): 'totp' | 'recovery' | null => {
    const tf = getTwoFactor(db, userId);
    if (!tf.secret) return null;
    const six = cleanCode(input);
    if (six) {
      const key = box.open(tf.secret, userId);
      if (!key) {
        log(`[beveiliging] het geheim voor tweestapsverificatie van gebruiker ${userId} is niet te ontsleutelen (een ander sleutelbestand?); een beheerder kan tweestapsverificatie voor dit account uitzetten`);
        return null;
      }
      const step = matchStep(key, six, clock(), tf.lastStep);
      return step !== null && consumeStep(db, userId, step) ? 'totp' : null;
    }
    const recovery = cleanRecoveryCode(input);
    if (recovery) return consumeRecoveryCode(db, userId, box.codeHash(recovery, userId), new Date(clock()).toISOString()) ? 'recovery' : null;
    return null;
  };

  /** Controleert een code met de eigen beperking voor codes. Stuurt zelf het foutantwoord (met `status`) en geeft dan null. */
  const confirmCode = (req: IncomingMessage, res: ServerResponse, user: { id: string; username: string }, given: unknown, status = 403): 'totp' | 'recovery' | null => {
    const { wait, attempt } = codeLimiter.begin(user.username, clientIp(req));
    if (!attempt) {
      tooMany(res, wait);
      return null;
    }
    const how = verifySecondFactor(user.id, given);
    if (!how) {
      send(res, status, { error_code: 'INVALID_CODE', error: 'de code klopt niet (of is al gebruikt)' });
      return null;
    }
    codeLimiter.succeed(attempt);
    return how;
  };

  /** De tweede inlogstap: het tussentoken uit de eerste stap plus een code. */
  const loginSecondStep = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson(req);
    const given = typeof body.challenge === 'string' ? body.challenge.slice(0, 200) : '';
    const key = hashToken(given);
    const ch = challenges.get(key);
    const user = ch && ch.expires > clock() ? getUserById(db, ch.userId) : undefined;
    if (!ch || !user || user.is_disabled) {
      challenges.delete(key);
      return send(res, 401, { error_code: 'CHALLENGE_EXPIRED', error: 'deze inlogpoging is verlopen; log opnieuw in met je wachtwoord' });
    }
    const how = confirmCode(req, res, user, body.code, 401);
    if (!how) {
      ch.attempts++;
      if (ch.attempts >= CHALLENGE_ATTEMPTS) challenges.delete(key); // daarna eerst opnieuw het wachtwoord
      return;
    }
    challenges.delete(key);
    const { token, id } = createSession(db, user.id, ch.device, ch.kind, { remember: ch.remember });
    const extra = how === 'recovery' ? { recovery_code_used: true, recovery_codes_left: getTwoFactor(db, user.id).recoveryLeft } : {};
    send(res, 200, { token, session_id: id, me: publicMe(user), ...extra });
  };

  /** Tweestapsverificatie van het eigen account: bekijken, aanzetten (geheim, dan bevestigen), uitzetten, nieuwe herstelcodes. */
  const twoFactor = async (req: IncomingMessage, res: ServerResponse, path: string, caller: Caller): Promise<void> => {
    const me = caller.user;
    const status = () => {
      const tf = getTwoFactor(db, me.id);
      return { enabled: Boolean(tf.secret), enabled_at: tf.enabledAt, recovery_codes_left: tf.secret ? tf.recoveryLeft : 0 };
    };
    if (path === '/api/v1/auth/2fa') {
      if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
      return send(res, 200, status());
    }
    if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik POST' });
    const body = await readJson(req);
    const nowIso = new Date(clock()).toISOString();
    const hashes = (codes: string[]): string[] => codes.map((c) => box.codeHash(cleanRecoveryCode(c)!, me.id));
    if (path === '/api/v1/auth/2fa/setup') {
      if (hasTwoFactor(db, me.id)) return send(res, 409, { error_code: 'CONFLICT', error: 'tweestapsverificatie staat al aan' });
      if (!(await confirmPassword(req, res, caller, body.password))) return undefined;
      const secret = newSecret();
      setPendingSecret(db, me.id, box.seal(secret, me.id), nowIso);
      return send(res, 200, { secret: base32Encode(secret), uri: otpauthUri(secret, me.username), expires_in: PENDING_MS / 1000 });
    }
    if (path === '/api/v1/auth/2fa/enable') {
      if (hasTwoFactor(db, me.id)) return send(res, 409, { error_code: 'CONFLICT', error: 'tweestapsverificatie staat al aan' });
      const tf = getTwoFactor(db, me.id);
      const pending = tf.pending && tf.pendingAt && clock() - Date.parse(tf.pendingAt) <= PENDING_MS ? box.open(tf.pending, me.id) : null;
      if (!pending) return send(res, 409, { error_code: 'CONFLICT', error: 'begin opnieuw: er is geen nieuw geheim (meer) om te bevestigen' });
      const { wait, attempt } = codeLimiter.begin(me.username, clientIp(req));
      if (!attempt) return tooMany(res, wait);
      const six = cleanCode(body.code);
      const step = six ? matchStep(pending, six, clock(), null) : null;
      if (step === null) return send(res, 403, { error_code: 'INVALID_CODE', error: 'de code klopt niet; controleer of de tijd op je telefoon goed staat' });
      codeLimiter.succeed(attempt);
      const codes = newRecoveryCodes();
      enableTwoFactor(db, me.id, box.seal(pending, me.id), step, hashes(codes), nowIso);
      log(`[beveiliging] tweestapsverificatie aangezet door "${me.username}"`);
      return send(res, 200, { ...status(), recovery_codes: codes });
    }
    if (path === '/api/v1/auth/2fa/disable' || path === '/api/v1/auth/2fa/recovery-codes') {
      if (!hasTwoFactor(db, me.id)) return send(res, 409, { error_code: 'CONFLICT', error: 'tweestapsverificatie staat niet aan' });
      if (!(await confirmPassword(req, res, caller, body.password))) return undefined;
      if (!confirmCode(req, res, me, body.code)) return undefined;
      if (path === '/api/v1/auth/2fa/disable') {
        disableTwoFactor(db, me.id);
        log(`[beveiliging] tweestapsverificatie uitgezet door "${me.username}"`);
        return send(res, 200, status());
      }
      const codes = newRecoveryCodes();
      replaceRecoveryCodes(db, me.id, hashes(codes), nowIso);
      log(`[beveiliging] nieuwe herstelcodes gemaakt door "${me.username}"`);
      return send(res, 200, { ...status(), recovery_codes: codes });
    }
    return send(res, 404, { error_code: 'NOT_FOUND', error: 'onbekend pad' });
  };

  const changePassword = async (req: IncomingMessage, res: ServerResponse, caller: Caller): Promise<void> => {
    const body = await readJson(req);
    if (!(await confirmPassword(req, res, caller, body.current_password, 'het huidige wachtwoord klopt niet'))) return;
    const next = validatePassword(body.new_password, caller.user.username);
    setPasswordHash(db, caller.user.id, await hashPassword(next), caller.sessionId); // andere apparaten moeten opnieuw inloggen
    closeStreams(caller.user.id); // live-verbindingen van andere apparaten; dit apparaat verbindt vanzelf opnieuw
    send(res, 200, { ok: true });
  };

  // ---------- beheer ----------

  const adminUsers = async (req: IncomingMessage, res: ServerResponse, path: string, caller: Caller): Promise<void> => {
    const view = (u: UserRow) => ({ ...publicMe(u), is_disabled: u.is_disabled, created_at: u.created_at, two_factor: hasTwoFactor(db, u.id), sso: ssoRoutes.isLinked(u.id) });
    if (path === '/api/v1/admin/users' && req.method === 'GET') return send(res, 200, { users: listUsers(db).map(view) });
    if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik POST' });
    const body = await readJson(req);
    if (path === '/api/v1/admin/users') {
      const password = validatePassword(body.password, typeof body.username === 'string' ? body.username : undefined);
      const user = createUser(db, {
        username: body.username as string, name: (body.name ?? body.username) as string, passwordHash: await hashPassword(password), isAdmin: body.is_admin === true,
      });
      return send(res, 200, { user: view(user) });
    }
    const id = typeof body.id === 'string' ? body.id : '';
    if (!getUserById(db, id)) return send(res, 404, { error_code: 'NOT_FOUND', error: 'gebruiker bestaat niet' });
    if (path === '/api/v1/admin/users/update') {
      if (id === caller.user.id && (body.is_disabled === true || body.is_admin === false)) {
        return send(res, 409, { error_code: 'CONFLICT', error: 'je kunt jezelf niet blokkeren of de beheerdersrechten afnemen' });
      }
      const user = updateUser(db, id, { name: body.name, is_admin: body.is_admin, is_disabled: body.is_disabled });
      if (user.is_disabled) closeStreams(id);
      return send(res, 200, { user: view(user) });
    }
    if (path === '/api/v1/admin/users/password') {
      const target = getUserById(db, id)!;
      setPasswordHash(db, id, await hashPassword(validatePassword(body.new_password, target.username)));
      closeStreams(id);
      return send(res, 200, { ok: true });
    }
    if (path === '/api/v1/admin/users/sso-unlink') {
      // Bijvoorbeeld voor een identiteit die (met OIDC_AUTO_CREATE) een nieuw account kreeg terwijl de persoon al een account had.
      const target = getUserById(db, id)!;
      const n = ssoRoutes.unlinkUser(id);
      log(`[beheer] koppeling met de identiteitsprovider van "${target.username}" verwijderd door beheerder "${caller.user.username}"${n ? '' : ' (was niet gekoppeld)'}`);
      return send(res, 200, { user: view(getUserById(db, id)!) });
    }
    if (path === '/api/v1/admin/users/2fa-reset') {
      // Voor wie zijn telefoon én herstelcodes kwijt is. De gebruiker blijft aangemeld waar hij al was en kan het daarna zelf weer aanzetten.
      const target = getUserById(db, id)!;
      const was = disableTwoFactor(db, id);
      log(`[beheer] tweestapsverificatie van "${target.username}" uitgezet door beheerder "${caller.user.username}"${was ? '' : ' (stond al uit)'}`);
      return send(res, 200, { user: view(getUserById(db, id)!) });
    }
    return send(res, 404, { error_code: 'NOT_FOUND', error: 'onbekend pad' });
  };

  /**
   * Een back-up downloaden in twee stappen. Eerst (aangemeld, met wachtwoord en zo nodig een code) een downloadbewijs: eenmalig,
   * een minuut geldig, gebonden aan deze sessie. Dan de download zelf met dat bewijs in het adres, zodat de browser het bestand
   * zelf (gestreamd, naar schijf) kan opslaan. Het sessietoken komt zo nooit in een adres.
   */
  const adminBackupTicket = async (req: IncomingMessage, res: ServerResponse, caller: Caller): Promise<void> => {
    // de stand: of downloaden kan, en de automatische back-ups (aan of uit, de laatste kopie, een fout)
    if (req.method === 'GET') return send(res, 200, { download: backup !== null, auto: autoBackup ? autoBackup.status() : { enabled: false } });
    if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET of POST' });
    if (!backup) return send(res, 404, { error_code: 'NOT_FOUND', error: 'back-ups downloaden staat op deze server uit' });
    const body = await readJson(req);
    const recent = (backupsByUser.get(caller.user.id) ?? []).filter((t) => t > clock() - 3_600_000);
    if (recent.length >= BACKUPS_PER_HOUR) {
      const wait = Math.ceil((recent[0] + 3_600_000 - clock()) / 1000);
      return send(res, 429, { error_code: 'TOO_MANY_REQUESTS', error: `hooguit ${BACKUPS_PER_HOUR} back-ups per uur; probeer het over ${Math.ceil(wait / 60)} minuten opnieuw` }, { 'Retry-After': String(wait) });
    }
    if (!(await confirmPassword(req, res, caller, body.password))) return undefined;
    if (hasTwoFactor(db, caller.user.id) && !confirmCode(req, res, caller.user, body.code)) return undefined;
    backupsByUser.set(caller.user.id, [...recent, clock()]);
    const ticket = `tkb_${randomBytes(32).toString('base64url')}`;
    tickets.set(hashToken(ticket), { userId: caller.user.id, sessionId: caller.sessionId, expires: clock() + TICKET_MS });
    forget(tickets, 1_000);
    return send(res, 200, { ticket, expires_in: TICKET_MS / 1000, path: `/api/v1/admin/backup/download?ticket=${ticket}` });
  };

  const adminBackupDownload = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
    const key = hashToken((url.searchParams.get('ticket') ?? '').slice(0, 200));
    const t = tickets.get(key);
    // loopt er al een back-up, dan blijft het bewijs geldig (tot het verloopt): zo opnieuw proberen kan zonder opnieuw het
    // wachtwoord en de code te geven, en telt niet nog eens mee voor het maximum per uur
    if (t && t.expires > clock() && backupRunning) return send(res, 503, { error_code: 'BUSY', error: 'er wordt al een back-up gemaakt; probeer het zo opnieuw' }, { 'Retry-After': '15' });
    tickets.delete(key); // eenmalig, ook als er hierna iets misgaat
    const user = t && t.expires > clock() ? getUserById(db, t.userId) : undefined;
    if (!backup || !t || !user || !user.is_admin || !sessionValid(db, t.userId, t.sessionId, clock(), policy)) {
      return send(res, 403, { error_code: 'FORBIDDEN', error: 'dit downloadbewijs is ongeldig of verlopen; vraag de back-up opnieuw aan' });
    }
    backupRunning = true;
    const started = clock();
    let archive: ReturnType<typeof createBackupArchive>;
    try {
      archive = createBackupArchive(db, { tmpDir: backup.tmpDir, attachmentsDir: backup.attachmentsDir, schemaVersion: SCHEMA_VERSION, now: new Date(started) });
    } catch (err) {
      backupRunning = false;
      log(`[beheer] back-up door "${user.username}" mislukt: ${(err as Error).message}`);
      return send(res, 500, { error_code: 'INTERNAL', error: 'de back-up kon niet worden gemaakt' });
    }
    const name = `tickory-backup-${new Date(started).toISOString().slice(0, 10)}.tar`;
    res.writeHead(200, {
      'Content-Type': 'application/x-tar',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      ...cors,
    });
    try {
      await pipeline(Readable.from(archive.chunks), res);
      const s = archive.summary;
      log(`[beheer] back-up gedownload door "${user.username}": ${(s.bytes / 1_000_000).toFixed(1)} MB, ${s.attachments} bijlage(n)${s.missing ? `, ${s.missing} ontbrekend` : ''}`);
    } catch (err) {
      log(`[beheer] back-up door "${user.username}" afgebroken: ${(err as Error).message}`);
      if (!res.destroyed) res.destroy();
    } finally {
      archive.cleanup();
      backupRunning = false;
    }
  };

  // Inloggen via OIDC: eigen tellers per adres (begin, terugkeer en het inwisselen van de code tellen elk; een gelukte poging geeft ze terug).
  const ssoRoutes = createSso({
    db, client: opts.oidc ?? null, clock, log, policy,
    limiter: opts.ssoLimiter ?? new LoginLimiter({ pair: 30, ip: 30, user: 1_000_000 }, limiter.windowMs, limiter.now),
    send, readJson, authenticate, clientIp, confirmPassword, confirmCode: (req, res, user, given) => confirmCode(req, res, user, given),
  });
  sso = ssoRoutes;
  // Koppelcodes (pairing.ts): een apparaat aanmelden vanuit een ingelogde sessie; inwisselen telt per adres (10 foute per kwartier).
  const pairing = createPairing({
    db, clock, log, policy,
    limiter: opts.pairLimiter ?? new LoginLimiter({ pair: 10, ip: 10, user: 1_000_000 }, limiter.windowMs, limiter.now),
    send, readJson, authenticate, clientIp, confirmPassword, confirmCode: (req, res, user, given) => confirmCode(req, res, user, given),
  });

  // ---------- routering ----------

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;

      if (req.method === 'OPTIONS' && opts.corsOrigin) {
        res.writeHead(204, {
          ...cors,
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Client-Id',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Max-Age': '600',
        });
        res.end();
        return;
      }

      if (path === '/health') {
        if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
        return send(res, 200, { ok: true });
      }

      if (!path.startsWith('/api/')) return await serveStatic(req, res, path);

      // Een verzoek moet binnen 30 seconden binnen zijn. Alleen een upload van een bijlage mag langer duren, maar die heeft zijn eigen
      // bewaking (te langzaam of stilgevallen = afgebroken, zie attachments.ts); anders houdt een trage afzender een verbinding eindeloos vast.
      // Dit gaat over het *ontvangen*: een GET of HEAD heeft geen inhoud (de kop bewaakt Node zelf, headersTimeout), en is het
      // antwoord eenmaal begonnen, dan is het verzoek binnen. Zo breekt de timer geen live-verbinding (/api/v1/events), back-up of
      // grote bijlage meer af die langer dan 30 seconden loopt; Node meldt 'end' bij een GET pas als niemand de (lege) inhoud las.
      if (!req.complete && req.method !== 'GET' && req.method !== 'HEAD' && !(path === '/api/v1/attachments' && req.method === 'POST')) {
        const timer = setTimeout(() => { if (!res.headersSent) req.destroy(); }, 30_000);
        req.once('end', () => clearTimeout(timer));
        req.once('close', () => clearTimeout(timer));
      }

      // Een knop uit een melding: de browser is op dat moment niet ingelogd; het ondertekende token is het bewijs.
      if (path === '/api/v1/push/action' && push) {
        if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik POST' });
        const before = currentRev(db);
        const outcome = push.handleAction((await readJson(req)).token);
        if (outcome.userId) broadcast(outcome.userId, null, audienceSince(db, before, outcome.userId));
        if (outcome.userId) push.flushNotifications().catch((err) => console.error('meldingen versturen mislukt', err));
        return outcome.ok ? send(res, 200, { ok: true }) : send(res, 400, { error_code: 'INVALID_REQUEST', error: outcome.error ?? 'niet gelukt' });
      }

      // Hoe je kunt inloggen (wachtwoord, SSO): voor het inlogscherm, dus zonder aanmelding.
      if (path === '/api/v1/auth/methods') {
        if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
        return send(res, 200, ssoRoutes.methods());
      }
      if (await ssoRoutes.handle(req, res, path, url)) return undefined;
      if (await pairing.handle(req, res, path)) return undefined;
      if ((path === '/api/v1/auth/login' || path === '/api/v1/auth/login/2fa') && ssoRoutes.passwordOff) {
        // OIDC_ONLY: alleen via de identiteitsprovider (en de noodcode van de opdrachtregel, `user signin-code`).
        return send(res, 403, { error_code: 'PASSWORD_LOGIN_OFF', error: 'inloggen met een wachtwoord staat op deze server uit; log in via de inlogdienst' });
      }
      if (path === '/api/v1/auth/login') {
        if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik POST' });
        return await login(req, res);
      }
      // De tweede inlogstap: het tussentoken uit de eerste stap is hier het bewijs, er is nog geen sessie.
      if (path === '/api/v1/auth/login/2fa') {
        if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik POST' });
        return await loginSecondStep(req, res);
      }
      // De download van een back-up: een navigatie van de browser, zonder header; het eenmalige downloadbewijs is het bewijs.
      if (path === '/api/v1/admin/backup/download') return await adminBackupDownload(req, res, url);

      const isAttachments = attachments !== null && (path === '/api/v1/attachments' || path.startsWith('/api/v1/attachments/'));
      const known = isAttachments || path === '/api/v1/sync' || path === '/api/v1/events' || path.startsWith('/api/v1/auth/') || path.startsWith('/api/v1/admin/users')
        || path === '/api/v1/admin/backup' || (push !== null && path.startsWith('/api/v1/push/')) || path.startsWith('/api/v1/projects/') || path.startsWith('/api/v1/notes/') || path === '/api/v1/stats' || path === '/api/v1/completed/recurring'
        || path === '/api/v1/quick-add' || path.startsWith('/api/v1/invites/') || path === '/api/v1/version' || path === '/api/v1/app/android';
      if (!known) return send(res, 404, { error_code: 'NOT_FOUND', error: 'onbekend pad' });
      const caller = authenticate(req);
      if (!caller) return send(res, 401, { error_code: 'UNAUTHORIZED', error: 'ongeldige of ontbrekende aanmelding' });

      if (path.startsWith('/api/v1/admin/')) {
        if (!caller.user.is_admin) return send(res, 403, { error_code: 'FORBIDDEN', error: 'alleen voor beheerders' });
        if (path === '/api/v1/admin/backup') return await adminBackupTicket(req, res, caller);
        return await adminUsers(req, res, path, caller);
      }

      if (path === '/api/v1/auth/me') {
        if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
        return send(res, 200, { me: publicMe(caller.user) });
      }
      if (path === '/api/v1/auth/logout') {
        if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik POST' });
        revokeSession(db, caller.user.id, caller.sessionId);
        closeStreams(caller.user.id, caller.sessionId);
        return send(res, 200, { ok: true });
      }
      if (path === '/api/v1/auth/password') {
        if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik POST' });
        return await changePassword(req, res, caller);
      }
      if (path === '/api/v1/auth/account/delete') {
        // je eigen account verwijderen: eerst zien of het mag, dan met wachtwoord (en code bij tweestapsverificatie)
        const blockers = accountBlockers(db, caller.user.id);
        if (req.method === 'GET') return send(res, 200, { can_delete: !isBlocked(blockers), ...blockers });
        if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET of POST' });
        const body = await readJson(req);
        if (isBlocked(blockers)) return send(res, 409, { error_code: 'CONFLICT', error: 'het account kan nog niet worden verwijderd', ...blockers });
        if (!(await confirmPassword(req, res, caller, body.password))) return undefined;
        if (hasTwoFactor(db, caller.user.id) && !confirmCode(req, res, caller.user, body.code)) return undefined;
        const username = caller.user.username;
        const before = deleteAccount(db, caller.user.id, (ids) => { attachments?.removeNow(ids); });
        closeStreams(caller.user.id);
        broadcast(null, null, audienceSince(db, before, caller.user.id));
        log(`[account] "${username}" heeft het eigen account verwijderd`);
        return send(res, 200, { ok: true });
      }
      if (path === '/api/v1/auth/sessions') {
        if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
        return send(res, 200, {
          sessions: listSessions(db, caller.user.id, clock(), policy).map((s) => ({ ...s, current: s.id === caller.sessionId })),
          policy: { idle_days: policy.idleDays, max_days: policy.maxDays },
        });
      }
      if (path === '/api/v1/auth/sessions/revoke-others') {
        if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik POST' });
        const count = revokeSessions(db, caller.user.id, caller.sessionId);
        for (const s of [...streams]) {
          if (s.userId === caller.user.id && s.sessionId !== caller.sessionId) { s.res.end(); streams.delete(s); }
        }
        return send(res, 200, { ok: true, revoked: count });
      }
      if (path === '/api/v1/auth/2fa' || path.startsWith('/api/v1/auth/2fa/')) return await twoFactor(req, res, path, caller);
      if (path === '/api/v1/auth/sessions/revoke') {
        if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik POST' });
        const body = await readJson(req);
        const sessionId = typeof body.id === 'string' ? body.id : '';
        if (!revokeSession(db, caller.user.id, sessionId)) return send(res, 404, { error_code: 'NOT_FOUND', error: 'deze sessie bestaat niet' });
        closeStreams(caller.user.id, sessionId);
        return send(res, 200, { ok: true });
      }
      if (path.startsWith('/api/v1/auth/')) return send(res, 404, { error_code: 'NOT_FOUND', error: 'onbekend pad' });

      if (push && path.startsWith('/api/v1/push/')) {
        const wants = (method: string): boolean => {
          if (req.method === method) return true;
          send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: `gebruik ${method}` });
          return false;
        };
        if (path === '/api/v1/push/key') return wants('GET') ? send(res, 200, { public_key: push.publicKey }) : undefined;
        if (path === '/api/v1/push/subscriptions') return wants('GET') ? send(res, 200, { subscriptions: push.list(caller.user.id, caller.sessionId) }) : undefined;
        if (path === '/api/v1/push/subscribe') return wants('POST') ? send(res, 200, push.subscribe(caller.user.id, caller.sessionId, await readJson(req))) : undefined;
        if (path === '/api/v1/push/unsubscribe') return wants('POST') ? send(res, 200, { ok: push.unsubscribe(caller.user.id, (await readJson(req)).endpoint) }) : undefined;
        if (path === '/api/v1/push/test') return wants('POST') ? send(res, 200, await push.sendTest(caller.user.id)) : undefined;
        return send(res, 404, { error_code: 'NOT_FOUND', error: 'onbekend pad' });
      }

      if (attachments && path.startsWith('/api/v1/attachments')) {
        if (path === '/api/v1/attachments') {
          if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik POST' });
          const up = await attachments.upload(req, caller.user.id, {
            id: url.searchParams.get('id'), taskId: url.searchParams.get('task_id'), noteId: url.searchParams.get('note_id'), projectId: url.searchParams.get('project_id'),
          });
          return send(res, 200, up);
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
        if (path === '/api/v1/attachments/limits') {
          return send(res, 200, {
            max_upload_bytes: attachments.maxUploadBytes, quota_bytes: attachments.quotaBytes, used_bytes: attachments.used(caller.user.id), per_task: LIMITS.attachmentsPerTask,
          });
        }
        const id = path.slice('/api/v1/attachments/'.length);
        return await attachments.download(req, res, caller.user.id, id, url.searchParams.get('inline') === '1', cors);
      }

      // Afvinkingen van terugkerende taken, voor Voltooid (stats.ts): uit de projecten die je nu ziet.
      if (path === '/api/v1/completed/recurring') {
        if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
        return send(res, 200, recurringCompletions(db, caller.user.id, { days: url.searchParams.get('days') }));
      }

      // Het productiviteitsoverzicht (stats.ts): alleen je eigen afvinkingen, alleen voor jezelf.
      if (path === '/api/v1/stats') {
        if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
        return send(res, 200, myStats(db, caller.user.id, { days: url.searchParams.get('days'), tz: url.searchParams.get('tz') }));
      }

      // De versiegeschiedenis van een notitie (noteHistory.ts): alleen voor de eigenaar, anders 404 zoals voor een onbekende notitie.
      if (path.startsWith('/api/v1/notes/')) {
        const m = /^\/api\/v1\/notes\/([^/]+)\/revisions(?:\/([^/]+))?$/.exec(path);
        if (!m) return send(res, 404, { error_code: 'NOT_FOUND', error: 'onbekend pad' });
        if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
        try {
          return send(res, 200, m[2] ? getRevision(db, caller.user.id, m[1], m[2]) : listRevisions(db, caller.user.id, m[1], { before: url.searchParams.get('before') }));
        } catch (err) {
          if (err instanceof SyncError) return send(res, STATUS_FOR[err.code] ?? 400, { error_code: err.code, error: err.message });
          throw err;
        }
      }

      // De versie van de server en de nieuwste release op GitHub (updateCheck.ts): voor iedereen die is aangemeld (de Android-app
      // vergelijkt er zijn eigen versie mee; de beheerder ziet of de server bijgewerkt kan worden).
      if (path === '/api/v1/version') {
        if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
        return send(res, 200, updateCheck ? updateCheck.status() : { version: serverVersion(), latest: null, update_available: false, checked_at: null, enabled: false });
      }

      // De APK van de versie van deze server: de Android-app werkt zichzelf hiermee stil bij als hij ouder is dan de server. De server
      // haalt hem één keer bij de GitHub-release; zo praat de telefoon niet met GitHub. Android installeert hem alleen als hij met
      // dezelfde sleutel is ondertekend als de app op de telefoon.
      if (path === '/api/v1/app/android') {
        if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
        if (!apkSource) return send(res, 404, { error_code: 'NOT_FOUND', error: 'deze server geeft de app niet door (UPDATE_CHECK=0)' });
        const apk = await apkSource.get();
        if (!apk) return send(res, 503, { error_code: 'UNAVAILABLE', error: 'de app van deze versie is (nog) niet op te halen' }, { 'Retry-After': '900' });
        res.writeHead(200, {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Length': apk.length,
          'Content-Disposition': `attachment; filename="tickory-${apkSource.version}.apk"`,
          'X-Tickory-Version': apkSource.version,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...cors,
        });
        res.end(apk);
        return;
      }

      // Uitnodigen via een link (invites.ts): de eigenaar beheert de links van een project; wie een link heeft, bekijkt en neemt hem aan.
      const invitesOf = /^\/api\/v1\/projects\/([^/]+)\/invites(?:\/([^/]+))?$/.exec(path);
      const invitePath = /^\/api\/v1\/invites\/([^/]+)(\/accept)?$/.exec(path);
      if (invitesOf || invitePath || path.startsWith('/api/v1/invites/')) {
        try {
          if (invitesOf) {
            const projectId = decodeURIComponent(invitesOf[1]);
            if (invitesOf[2]) {
              if (req.method !== 'DELETE') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik DELETE' });
              return send(res, 200, revokeInvite(db, caller.user.id, projectId, decodeURIComponent(invitesOf[2])));
            }
            if (req.method === 'GET') return send(res, 200, listInvites(db, caller.user.id, projectId, clock()));
            if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET of POST' });
            return send(res, 200, createInvite(db, caller.user.id, projectId, await readJson(req), clock()));
          }
          if (!invitePath) return send(res, 404, { error_code: 'NOT_FOUND', error: 'onbekend pad' });
          // een paar pogingen per persoon: een token is niet te raden, maar wie het probeert, hoeft niet door te kunnen
          const recent = (inviteTries.get(caller.user.id) ?? []).filter((t) => t > clock() - 600_000);
          if (recent.length >= INVITE_TRIES) return send(res, 429, { error_code: 'TOO_MANY_REQUESTS', error: 'te veel pogingen; probeer het over een paar minuten opnieuw' }, { 'Retry-After': '600' });
          inviteTries.set(caller.user.id, [...recent, clock()]);
          const token = decodeURIComponent(invitePath[1]);
          if (!invitePath[2]) {
            if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
            return send(res, 200, previewInvite(db, caller.user.id, token, clock()));
          }
          if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik POST' });
          const before = currentRev(db);
          const result = acceptInvite(db, caller.user.id, token, clock());
          if (currentRev(db) !== before) {
            broadcast(null, null, audienceSince(db, before, caller.user.id));
            push?.flushNotifications().catch((e) => console.error('meldingen versturen mislukt', e));
          }
          return send(res, 200, result);
        } catch (err) {
          if (err instanceof InviteError || err instanceof SyncError) return send(res, STATUS_FOR[err.code] ?? 400, { error_code: err.code, error: err.message });
          // een kapotte %-codering in het adres (decodeURIComponent): een onbekend pad, geen interne fout
          if (err instanceof URIError) return send(res, 404, { error_code: 'NOT_FOUND', error: 'onbekend pad' });
          throw err;
        }
      }

      // Het activiteitenlogboek van een project (activity.ts): alleen voor wie het project nu ziet, anders 404 zoals voor een onbekend project.
      if (path.startsWith('/api/v1/projects/')) {
        const m = /^\/api\/v1\/projects\/([^/]+)\/activity$/.exec(path);
        if (!m) return send(res, 404, { error_code: 'NOT_FOUND', error: 'onbekend pad' });
        if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
        const q = url.searchParams;
        return send(res, 200, listActivity(db, caller.user.id, m[1], { before: q.get('before'), limit: q.get('limit'), kinds: q.get('kinds') }));
      }

      // Snel toevoegen (quickadd.ts): één regel tekst wordt een taak, met dezelfde herkenning en dezelfde commando's als de web-app.
      // Elk antwoord, ook een weigering, heeft `quick_add`: zo ziet de Android-app het verschil met een oudere server (404).
      if (path === '/api/v1/quick-add') {
        if (req.method !== 'POST') return send(res, 405, { quick_add: QUICK_ADD_VERSION, error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik POST' });
        const body = await readJson(req);
        const wait = quickAddLimiter.take(caller.user.id, body.dry_run === true ? 'preview' : 'add');
        if (wait > 0) {
          return send(res, 429, { quick_add: QUICK_ADD_VERSION, error_code: 'TOO_MANY_REQUESTS', error: `te veel verzoeken; probeer het over ${wait} seconden opnieuw` }, { 'Retry-After': String(wait) });
        }
        const before = currentRev(db);
        try {
          send(res, 200, await quickAdd(db, caller.user.id, body, clock()));
        } catch (err) {
          if (!(err instanceof SyncError)) throw err;
          send(res, STATUS_FOR[err.code] ?? 400, { quick_add: QUICK_ADD_VERSION, error_code: err.code, error: err.message });
        }
        if (currentRev(db) !== before) {
          broadcast(caller.user.id, null, audienceSince(db, before, caller.user.id));
          push?.flushNotifications().catch((e) => console.error('meldingen versturen mislukt', e));
        }
        return;
      }

      if (path === '/api/v1/events') {
        if (req.method !== 'GET') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik GET' });
        let mine = 0;
        for (const s of streams) if (s.userId === caller.user.id) mine++;
        if (mine >= LIMITS.sseConnectionsPerUser) {
          return send(res, 429, { error_code: 'TOO_MANY_CONNECTIONS', error: `te veel live-verbindingen tegelijk (maximaal ${LIMITS.sseConnectionsPerUser}); sluit een tabblad of apparaat dat je niet gebruikt` });
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
          ...cors,
        });
        res.write('event: hello\ndata: {}\n\n'); // geen versienummer: dat telt over alle gebruikers samen
        const stream: Stream = { res, userId: caller.user.id, sessionId: caller.sessionId };
        streams.add(stream);
        const ping = setInterval(() => {
          // een ingetrokken sessie of geblokkeerd account houdt de verbinding niet open
          if (!findSession(db, req.headers.authorization?.slice(7) ?? '', clock(), policy)) {
            res.end();
            return;
          }
          res.write(': ping\n\n');
        }, 25_000);
        req.on('close', () => {
          clearInterval(ping);
          streams.delete(stream);
        });
        return;
      }

      // POST /api/v1/sync
      if (req.method !== 'POST') return send(res, 405, { error_code: 'METHOD_NOT_ALLOWED', error: 'gebruik POST' });
      const payload = await readJson(req);
      const clientHeader = req.headers['x-client-id'];
      const clientId = typeof clientHeader === 'string' && CLIENT_ID_RE.test(clientHeader) ? clientHeader : null;
      const before = currentRev(db);
      const result = handleSync(db, payload, caller.user.id);
      const after = currentRev(db);
      send(res, 200, result);
      if (after !== before) attachments?.purgeDeleted(); // bestanden van verwijderde bijlagen weg, ruimte terug
      if (after !== before) broadcast(caller.user.id, clientId, audienceSince(db, before, caller.user.id));
      if (after !== before) push?.flushNotifications().catch((err) => console.error('meldingen versturen mislukt', err)); // meldingen bij samenwerken (notify.ts)
    } catch (err) {
      if (err instanceof SyncError) {
        // De body is op dit punt volledig weggelezen, dus de verbinding kan gewoon open blijven.
        // Is de body nog niet (helemaal) gelezen, dan sluiten we de verbinding niet meteen: sluiten met ongelezen gegevens geeft bij
        // de afzender vaak een verbroken verbinding in plaats van ons antwoord. Node leest de rest weg zodra het antwoord klaar is; wij
        // begrenzen hoe lang en hoeveel. Wie te langzaam was, krijgt zijn antwoord en daarna korte tijd om het te lezen.
        if (!res.headersSent && !res.destroyed) send(res, STATUS_FOR[err.code] ?? 400, { error_code: err.code, error: err.message }, err.code === 'BUSY' ? { 'Retry-After': '5' } : {});
        if (!req.complete && !req.destroyed) {
          let seen = 0;
          const stop = (ms: number): void => { const t = setTimeout(() => req.destroy(), ms); t.unref(); req.once('close', () => clearTimeout(t)); };
          req.on('data', (c: Buffer) => { seen += c.length; if (seen > DRAIN_LIMIT) req.destroy(); });
          if (err.code === 'TIMEOUT' || err.cut) {
            // kort na het antwoord dicht; en als het antwoord al weg is, of het signaal daarvan nooit komt (een drukke server,
            // een afzender die niets meer leest), toch binnen een paar seconden: anders bleef zo'n verbinding open hangen
            if (res.writableFinished) stop(250);
            else { res.once('finish', () => stop(250)); stop(3000); }
          } else {
            stop(10_000);
          }
        }
        return;
      }
      console.error('onverwachte fout', err);
      if (!res.headersSent) send(res, 500, { error_code: 'INTERNAL', error: 'interne fout' });
    }
  });

  // Een afzender die een body eindeloos laat doorlopen, houdt een verbinding hooguit 30 seconden vast: dat bewaakt de routering
  // hierboven per verzoek (voor een upload van een bijlage geldt een eigen, langere bewaking). `requestTimeout` van Node geldt voor
  // alle verzoeken tegelijk en zou een grote upload na 30 seconden afkappen.
  server.requestTimeout = 0;
  server.headersTimeout = 10_000;

  return {
    server,
    close: () =>
      new Promise((resolveClose) => {
        if (pushTimer) clearInterval(pushTimer);
        if (sweepTimer) clearInterval(sweepTimer);
        if (sessionTimer) clearInterval(sessionTimer);
        if (autoTimer) clearInterval(autoTimer);
        if (autoFirst) clearTimeout(autoFirst);
        if (updateTimer) clearInterval(updateTimer);
        if (updateFirst) clearTimeout(updateFirst);
        for (const s of streams) s.res.end();
        streams.clear();
        server.close(() => resolveClose());
        server.closeAllConnections();
      }),
  };
}

// ---------- opstarten en beheeropdrachten ----------

/** Vraagt om een wachtwoord zonder het te tonen. Alleen voor een interactieve terminal. */
function askHidden(prompt: string): Promise<string> {
  return new Promise((done, abort) => {
    if (!process.stdin.isTTY) return abort(new Error('geen terminal; geef het wachtwoord mee in de omgevingsvariabele TODO_PASSWORD'));
    process.stdout.write(prompt);
    let text = '';
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stdout.write('\n');
          return done(text);
        }
        if (ch === '\u0003') { process.stdout.write('\n'); process.exit(130); }
        if (ch === '\u007f' || ch === '\b') text = [...text].slice(0, -1).join('');
        else text += ch;
      }
    };
    process.stdin.on('data', onData);
  });
}

async function passwordFor(username: string): Promise<string> {
  const given = process.env.TODO_PASSWORD;
  if (given) return validatePassword(given, username);
  const a = await askHidden(`Wachtwoord voor ${username}: `);
  const b = await askHidden('Nog een keer: ');
  if (a !== b) throw new Error('de wachtwoorden zijn niet gelijk');
  return validatePassword(a, username);
}

function openDatabase(): DatabaseSync {
  const dbPath = process.env.DB_PATH ?? './data/todo.db';
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  createSchema(db);
  return db;
}

/** Een aantal megabytes uit de omgeving; ongeldig of niet ingesteld geeft de standaardwaarde (met een waarschuwing bij een ongeldige waarde). */
export function megabytesFrom(env: Record<string, string | undefined>, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) {
    console.warn(`${name} is geen geldig aantal megabytes (${raw}); de standaardwaarde ${fallback} wordt gebruikt.`);
    return fallback;
  }
  return n;
}

/** Een aantal dagen uit de omgeving (0 = uit); ongeldig of niet ingesteld geeft de standaardwaarde (met een waarschuwing bij een ongeldige waarde). */
export function daysFrom(env: Record<string, string | undefined>, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 100_000) {
    console.warn(`${name} is geen geldig aantal dagen (${raw}); de standaardwaarde ${fallback} wordt gebruikt.`);
    return fallback;
  }
  return n;
}

/** Wanneer sessies verlopen, uit SESSION_IDLE_DAYS (standaard 90) en SESSION_MAX_DAYS (standaard 365); 0 zet een grens uit. */
export const sessionPolicyFrom = (env: Record<string, string | undefined>): SessionPolicy => ({
  idleDays: daysFrom(env, 'SESSION_IDLE_DAYS', DEFAULT_SESSION_POLICY.idleDays),
  maxDays: daysFrom(env, 'SESSION_MAX_DAYS', DEFAULT_SESSION_POLICY.maxDays),
});

/**
 * De sleutel voor tweestapsverificatie (zie totp.ts): uit het bestand `path`, of, als dat er nog niet is, een nieuwe die in dat
 * bestand wordt gezet (alleen leesbaar voor de eigenaar). Het bestand staat naast de database maar er bewust buiten: wie alleen
 * een back-up van de database heeft, kan de geheimen niet lezen. Gooit bij een onleesbaar of ongeldig bestand.
 */
export function loadSecretKey(path: string): Buffer {
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${randomBytes(32).toString('base64url')}\n`, { mode: 0o600, flag: 'wx' });
  }
  const key = Buffer.from(readFileSync(path, 'utf8').trim(), 'base64url');
  if (key.length !== 32) throw new Error(`het sleutelbestand ${path} bevat geen geldige sleutel (32 bytes, base64url)`);
  return key;
}

/**
 * De map met bijlagen: ATTACHMENTS_DIR, anders `attachments` naast de database (in Docker dus in het datavolume). Bij een database in
 * het geheugen een tijdelijke map. Controleert bij het opstarten of map en database nog bij elkaar passen.
 */
function openAttachments(db: DatabaseSync): Attachments {
  const dbPath = process.env.DB_PATH ?? './data/todo.db';
  const dir = process.env.ATTACHMENTS_DIR || (dbPath === ':memory:' ? mkdtempSync(join(tmpdir(), 'tickory-attachments-')) : join(dirname(resolve(dbPath)), 'attachments'));
  mkdirSync(dir, { recursive: true });
  const attachments = createAttachments(db, {
    dir,
    maxUploadBytes: Math.floor(megabytesFrom(process.env, 'MAX_UPLOAD_MB', 25) * 1_000_000),
    quotaBytes: Math.floor(megabytesFrom(process.env, 'ATTACHMENT_QUOTA_MB', 1024) * 1_000_000),
  });
  const report = attachments.check();
  if (report.strayFiles || report.rowsRemoved || report.missing) {
    console.log(`Bijlagen gecontroleerd: ${report.strayFiles} bestand(en) zonder bijlage opgeruimd, ${report.rowsRemoved} verweesde regel(s) verwijderd${report.missing ? `, ${report.missing} bijlage(n) waarvan het bestand ontbreekt (teruggezette back-up?)` : ''}.`);
  }
  return attachments;
}

/**
 * Het wachtwoord van het eerste account: uit TODO_ADMIN_PASSWORD, of uit het bestand dat TODO_ADMIN_PASSWORD_FILE aanwijst
 * (bijvoorbeeld een Docker-secret onder /run/secrets). Met een bestand komt het wachtwoord niet in de omgeving van de container
 * te staan, waar `docker inspect` het blijvend toont. Een eindregel aan het eind van het bestand hoort er niet bij.
 */
export function adminPasswordFrom(env: Record<string, string | undefined>): string | undefined {
  if (env.TODO_ADMIN_PASSWORD) return env.TODO_ADMIN_PASSWORD;
  const file = env.TODO_ADMIN_PASSWORD_FILE;
  if (!file) return undefined;
  try {
    return readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  } catch (err) {
    throw new Error(`TODO_ADMIN_PASSWORD_FILE (${file}) is niet te lezen: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`);
  }
}

/**
 * Maakt het eerste account (beheerder) uit TODO_ADMIN_USER en het wachtwoord uit de omgeving, als er nog geen accounts zijn.
 * Geeft het account terug, of null als er niets is ingesteld. Gooit bij een ongeldig wachtwoord of een onleesbaar bestand.
 */
export async function createFirstAccount(db: DatabaseSync, env: Record<string, string | undefined>): Promise<UserRow | null> {
  if (countUsers(db) !== 0) return null;
  const admin = env.TODO_ADMIN_USER;
  const password = adminPasswordFrom(env);
  if (!admin || !password) return null;
  return createUser(db, { username: admin, name: env.TODO_ADMIN_NAME || admin, passwordHash: await hashPassword(validatePassword(password, admin)), isAdmin: true });
}

async function userCommand(args: string[]): Promise<void> {
  const [action, username, ...rest] = args;
  const db = openDatabase();
  const flag = (name: string): string | undefined => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const target = () => {
    const u = username ? getUserByName(db, username) : undefined;
    if (!u) throw new Error(`gebruiker "${username ?? ''}" bestaat niet`);
    return u;
  };
  switch (action) {
    case 'list':
      for (const u of listUsers(db)) console.log(`${u.username.padEnd(24)} ${u.name.padEnd(28)} ${u.is_admin ? 'beheerder' : 'gebruiker'}${u.is_disabled ? ' (geblokkeerd)' : ''}`);
      break;
    case 'add': {
      if (!username) throw new Error('gebruik: user add <gebruikersnaam> [--name "Volledige naam"] [--admin]');
      const u = createUser(db, { username, name: flag('--name') ?? username, passwordHash: await hashPassword(await passwordFor(username)), isAdmin: rest.includes('--admin') });
      console.log(`Account "${u.username}" aangemaakt${u.is_admin ? ' (beheerder)' : ''}.`);
      break;
    }
    case 'passwd': {
      const u = target();
      setPasswordHash(db, u.id, await hashPassword(await passwordFor(u.username)));
      console.log(`Wachtwoord van "${u.username}" gewijzigd; alle apparaten van deze gebruiker zijn afgemeld.`);
      break;
    }
    case 'disable': case 'enable': {
      const u = target();
      updateUser(db, u.id, { is_disabled: action === 'disable' });
      console.log(`Account "${u.username}" is ${action === 'disable' ? 'geblokkeerd' : 'weer actief'}.`);
      break;
    }
    case 'logout-all': {
      const u = target();
      revokeSessions(db, u.id);
      console.log(`Alle apparaten van "${u.username}" zijn afgemeld.`);
      break;
    }
    case 'reset-2fa': {
      const u = target();
      const was = disableTwoFactor(db, u.id);
      console.log(was ? `Tweestapsverificatie van "${u.username}" is uitgezet; inloggen kan weer met alleen het wachtwoord.` : `Tweestapsverificatie van "${u.username}" stond al uit.`);
      break;
    }
    case 'signin-code': {
      // De noodroute, ook met OIDC_ONLY of als de identiteitsprovider niet werkt: een eenmalige code die een kwartier geldt.
      const u = target();
      if (u.is_disabled) throw new Error(`account "${u.username}" is geblokkeerd`);
      const code = createLoginCode(db, { userId: u.id, kind: 'emergency', bindingHash: null, device: 'Noodcode', ttlMs: EMERGENCY_MS, nowMs: Date.now() });
      const base = (process.env.PUBLIC_URL ?? '').trim().replace(/[/]+$/, '');
      console.log(`Eenmalige inlogcode voor "${u.username}", een kwartier geldig. Open in de browser:\n  ${base || '<adres van Tickory>'}/#signin=${code}\nDeel deze link met niemand; hij werkt één keer.`);
      break;
    }
    default:
      throw new Error('gebruik: user list | add <naam> [--name "…"] [--admin] | passwd <naam> | disable <naam> | enable <naam> | logout-all <naam> | reset-2fa <naam> | signin-code <naam>');
  }
  db.close();
}

if (import.meta.main) {
  if (process.argv[2] === 'user') {
    userCommand(process.argv.slice(3)).catch((err: Error) => {
      console.error(`Fout: ${err.message}`);
      process.exit(1);
    });
  } else {
    const db = openDatabase();
    if (countUsers(db) === 0) {
      try {
        const u = await createFirstAccount(db, process.env);
        if (u) {
          console.log(`Eerste account "${u.username}" (beheerder) aangemaakt. Haal TODO_ADMIN_PASSWORD nu uit je instellingen en maak de container opnieuw aan; het wachtwoord blijft anders in de configuratie van de container staan.`);
          delete process.env.TODO_ADMIN_PASSWORD; // het hoeft niet in de omgeving van dit proces te blijven
        } else {
          console.warn('Er zijn nog geen accounts. Zet TODO_ADMIN_USER en TODO_ADMIN_PASSWORD (of TODO_ADMIN_PASSWORD_FILE; minimaal 10 tekens) en start opnieuw, of gebruik: node server/main.ts user add <naam> --admin');
        }
      } catch (err) {
        console.error(`Het eerste account kon niet worden aangemaakt: ${(err as Error).message}`);
        process.exit(1);
      }
    }
    const host = process.env.HOST ?? '127.0.0.1';
    const port = Number(process.env.PORT ?? 8787);
    // Meldingen in de browser. VAPID_SUBJECT is het contactadres van de beheerder voor de pushdienst ("mailto:…" of een
    // https-adres); zonder gaat er geen contactadres mee.
    if (process.env.VAPID_SUBJECT && !/^(mailto:[^\s@]+@[^\s@]+|https:\/\/[^\s]+)$/.test(process.env.VAPID_SUBJECT)) {
      console.warn('VAPID_SUBJECT is geen "mailto:…" of https-adres en wordt genegeerd.');
    }
    let push: ReturnType<typeof createPush>;
    try {
      push = createPush({
        db, subject: process.env.VAPID_SUBJECT, defaultTimeZone: process.env.DEFAULT_TIMEZONE,
        // extra pushdiensten die mogen (bijvoorbeeld een eigen dienst), als komma-gescheiden domeinen
        extraAllowedHosts: (process.env.PUSH_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean),
      });
    } catch (err) {
      console.error(`Fout: ${(err as Error).message}`);
      process.exit(1);
    }
    const attachments = openAttachments(db);
    const dbPath = process.env.DB_PATH ?? './data/todo.db';
    const dataDir = dbPath === ':memory:' ? tmpdir() : dirname(resolve(dbPath));
    let secretKey: Buffer;
    try {
      // Het sleutelbestand voor tweestapsverificatie: SECRET_KEY_FILE, anders secret.key naast de database (in Docker: in het volume).
      secretKey = dbPath === ':memory:' && !process.env.SECRET_KEY_FILE ? randomBytes(32) : loadSecretKey(resolve(process.env.SECRET_KEY_FILE || join(dataDir, 'secret.key')));
    } catch (err) {
      console.error(`Fout: ${(err as Error).message}`);
      process.exit(1);
    }
    let oidc: OidcClient | null = null;
    try {
      // Inloggen via OpenID Connect (OIDC_ISSUER en verder; zie .env.example). Een onvolledige of onveilige instelling stopt de start.
      const oidcConfig = oidcConfigFrom(process.env);
      if (oidcConfig) {
        oidc = createOidcClient(oidcConfig);
        Reflect.deleteProperty(process.env, 'OIDC_CLIENT_SECRET'); // het hoeft niet in de omgeving van dit proces te blijven
        console.log(`Inloggen via OIDC staat aan (${oidcConfig.issuer}; knop "${oidcConfig.buttonName}"${oidcConfig.autoCreate ? ', nieuwe accounts automatisch' : ''}${oidcConfig.only ? ', inloggen met een wachtwoord staat uit' : ''}).`);
        // Alvast de discovery ophalen: een fout staat dan meteen in het log (de server start toch, en probeert het bij inloggen opnieuw).
        oidc.discovery().catch((err) => console.warn(`OIDC: de identiteitsprovider is nog niet bereikbaar: ${(err as Error).message}`));
      }
    } catch (err) {
      console.error(`Fout in de instellingen voor OIDC: ${(err as Error).message}`);
      process.exit(1);
    }
    let autoBackup: AutoBackup | null = null;
    try {
      // Automatische back-ups (BACKUP_DIR, BACKUP_TIME, BACKUP_KEEP; zie autoBackup.ts). Een ongeldige instelling stopt de start.
      const config = autoBackupConfig(process.env);
      if (config) {
        if (dbPath === ':memory:') throw new Error('een database in het geheugen (DB_PATH=:memory:) kan niet worden gekopieerd');
        autoBackup = createAutoBackup(config, { dbPath, attachmentsDir: attachments.dir });
        console.log(`Automatische back-ups staan aan: elke dag na ${config.time}${config.timeZone ? ` (${config.timeZone})` : ''} in ${config.dir}; de nieuwste ${config.keep} blijven.`);
      }
    } catch (err) {
      console.error(`Fout in de instellingen voor automatische back-ups: ${(err as Error).message}`);
      process.exit(1);
    }
    // Kijken of er een nieuwere release op GitHub staat (UPDATE_CHECK=0 zet het uit; zie updateCheck.ts)
    const updateCheck = updateCheckEnabled(process.env) ? createUpdateCheck() : null;
    if (!updateCheck) console.log('Kijken naar nieuwe versies staat uit (UPDATE_CHECK=0); de Android-app werkt zichzelf dan niet bij.');
    // de APK van deze versie voor het stille bijwerken van de Android-app (ook van GitHub, dus ook alleen als UPDATE_CHECK aan staat)
    const apkSource = updateCheck ? createApkSource() : null;
    const app = createApp({
      db, push, attachments, corsOrigin: process.env.CORS_ORIGIN || undefined, trustProxy: trustProxyFrom(process.env.TRUST_PROXY),
      sessionPolicy: sessionPolicyFrom(process.env), secretKey, oidc, autoBackup, updateCheck, apkSource,
      // de tijdelijke kopie voor een back-up staat naast de database: in Docker is /tmp een (kleine) geheugenschijf
      backup: { tmpDir: dataDir, attachmentsDir: attachments.dir },
    });
    app.server.listen(port, host, () => console.log(`Tickory luistert op http://${host}:${port} (database: ${process.env.DB_PATH ?? './data/todo.db'})`));
    const stop = () => app.close().then(() => { db.close(); process.exit(0); });
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }
}
