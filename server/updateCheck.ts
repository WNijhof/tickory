// Is er een nieuwere Tickory? De server kijkt twee keer per dag bij GitHub wat de nieuwste release is (een GET op de openbare API,
// zonder iets over deze server of zijn gebruikers mee te sturen; alleen een vaste User-Agent). De apps vragen het aan de eigen server
// (GET /api/v1/version), zodat telefoons en browsers zelf nooit met GitHub praten.
//
//   UPDATE_CHECK=0   uit (geen enkele verbinding met GitHub)
//
// De beheerder ziet in de app dat de server bijgewerkt kan worden; in de Android-app ziet iedereen dat er een nieuwere app is, met
// een link naar de release (de APK). Alleen adressen op github.com/WNijhof/tickory worden doorgegeven.
//
// De Android-app werkt zichzelf stil bij naar de versie van deze server. De APK van die versie haalt de server één keer bij de
// GitHub-release en geeft hem uit het geheugen door (GET /api/v1/app/android, createApkSource); zo praat ook de telefoon niet met GitHub.
// Met UPDATE_CHECK=0 doet de server dat niet, en werkt de app zichzelf niet bij.

import { readFileSync } from 'node:fs';
import { compareVersions } from '../shared/version.js';

export { compareVersions };

export const RELEASES_API = 'https://api.github.com/repos/WNijhof/tickory/releases/latest';
const OUR_RELEASES = /^https:\/\/github\.com\/WNijhof\/tickory\/releases\/[\w./%-]+$/;
const VERSION = /^v?(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;

export interface Release { version: string; url: string; published_at: string | null; apk_url: string | null }
export interface UpdateStatus {
  /** De versie van deze server. */
  version: string;
  /** De nieuwste release op GitHub, of null (nog niet gekeken, uit, of niet gelukt). */
  latest: Release | null;
  /** Is `latest` nieuwer dan deze server? */
  update_available: boolean;
  checked_at: string | null;
  enabled: boolean;
}

/** De versie van deze server, uit package.json (dat zit ook in het Docker-image). */
export function serverVersion(): string {
  try {
    const v = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
    return typeof v === 'string' && VERSION.test(v) ? v.replace(/^v/, '') : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Het antwoord van GitHub (releases/latest) als release; null als het er niet uitziet als een release van ons. */
export function parseRelease(json: unknown): Release | null {
  if (!json || typeof json !== 'object') return null;
  const r = json as Record<string, unknown>;
  if (r.draft === true || r.prerelease === true) return null;
  const tag = typeof r.tag_name === 'string' ? r.tag_name.trim() : '';
  if (!VERSION.test(tag)) return null;
  const url = typeof r.html_url === 'string' && OUR_RELEASES.test(r.html_url) ? r.html_url : null;
  if (!url) return null;
  const assets = Array.isArray(r.assets) ? r.assets as Record<string, unknown>[] : [];
  const apk = assets.find((a) => typeof a?.name === 'string' && /\.apk$/i.test(a.name) && typeof a.browser_download_url === 'string' && OUR_RELEASES.test(a.browser_download_url));
  const published = typeof r.published_at === 'string' && !Number.isNaN(Date.parse(r.published_at)) ? new Date(r.published_at).toISOString() : null;
  return { version: tag.replace(/^v/, ''), url, published_at: published, apk_url: (apk?.browser_download_url as string | undefined) ?? null };
}

export const updateCheckEnabled = (env: Record<string, string | undefined>): boolean => (env.UPDATE_CHECK ?? '1').trim() !== '0';

/**
 * @param opts.fetch voor tests; standaard de gewone fetch
 * @param opts.url het adres van de API (standaard GitHub; anders alleen voor tests)
 */
export function createUpdateCheck(opts: { current?: string; fetch?: typeof fetch; now?: () => number; log?: (line: string) => void; url?: string } = {}) {
  const current = opts.current ?? serverVersion();
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((line: string) => console.log(line));
  let latest: Release | null = null;
  let checkedAt: string | null = null;
  let announced = '';

  /** Eén keer kijken. Een fout (geen verbinding, GitHub weigert) laat de vorige uitkomst staan. */
  async function check(): Promise<void> {
    try {
      const res = await fetchFn(opts.url ?? RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Tickory-update-check' },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404) { latest = null; checkedAt = new Date(now()).toISOString(); return; } // nog geen release
      if (!res.ok) throw new Error(`GitHub antwoordde ${res.status}`);
      const found = parseRelease(await res.json());
      if (!found) throw new Error('het antwoord van GitHub was geen bruikbare release');
      latest = found;
      checkedAt = new Date(now()).toISOString();
      if (compareVersions(found.version, current) > 0 && announced !== found.version) {
        announced = found.version;
        log(`Er is een nieuwere Tickory: ${found.version} (deze server draait ${current}). Zie ${found.url}`);
      }
    } catch (err) {
      console.warn(`kijken of er een nieuwere Tickory is, lukte niet: ${(err as Error).message}`);
    }
  }

  function status(): UpdateStatus {
    return { version: current, latest, update_available: latest !== null && compareVersions(latest.version, current) > 0, checked_at: checkedAt, enabled: true };
  }

  return { check, status };
}

export type UpdateCheck = ReturnType<typeof createUpdateCheck>;

// ---------- de APK voor de Android-app ----------

/** De APK van precies deze versie, zoals .github/workflows/android.yml hem aan de release hangt. */
export const apkUrl = (version: string): string => `https://github.com/WNijhof/tickory/releases/download/v${version}/tickory-${version}.apk`;
/** GitHub stuurt een download door naar zijn eigen opslag; alleen daar mag het antwoord vandaan komen. */
const APK_HOSTS = /^(?:github\.com|[a-z0-9-]+\.githubusercontent\.com)$/;
/** De APK is een paar MB; dit is de bovengrens. */
export const MAX_APK_BYTES = 64 * 1024 * 1024;
/** Lukte het niet (de APK staat nog niet bij de release: die wordt apart gebouwd), dan pas na zo lang opnieuw proberen. */
export const APK_RETRY_MS = 15 * 60_000;

/**
 * De APK van de versie van deze server, opgehaald bij de eerste vraag en daarna uit het geheugen. Tegelijk vragen = één download.
 *
 * @param opts.fetch voor tests; standaard de gewone fetch
 */
export function createApkSource(opts: { version?: string; fetch?: typeof fetch; now?: () => number; log?: (line: string) => void } = {}) {
  const version = opts.version ?? serverVersion();
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((line: string) => console.warn(line));
  let apk: Buffer | null = null;
  let failedAt = -Infinity;
  let pending: Promise<Buffer | null> | null = null;

  async function download(): Promise<Buffer | null> {
    try {
      const res = await fetchFn(apkUrl(version), { headers: { 'User-Agent': 'Tickory-update-check' }, redirect: 'follow', signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`GitHub antwoordde ${res.status}`);
      const final = new URL(res.url || apkUrl(version));
      if (final.protocol !== 'https:' || !APK_HOSTS.test(final.hostname)) throw new Error(`doorgestuurd naar een onbekend adres (${final.hostname})`);
      if (Number(res.headers.get('content-length') ?? 0) > MAX_APK_BYTES) throw new Error('de APK is te groot');
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of (res.body ?? []) as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > MAX_APK_BYTES) throw new Error('de APK is te groot');
        chunks.push(Buffer.from(chunk));
      }
      const buf = Buffer.concat(chunks);
      // een APK is een zip: begint met PK 03 04 (geen HTML-pagina van een tussenliggende dienst)
      if (buf.length < 1024 || buf.readUInt32LE(0) !== 0x04034b50) throw new Error('het antwoord is geen APK');
      apk = buf;
      return buf;
    } catch (err) {
      failedAt = now();
      log(`de Android-app ${version} ophalen voor de telefoons lukte niet: ${(err as Error).message}`);
      return null;
    }
  }

  return {
    version,
    /** De APK, of null (nog niet bij de release, geen verbinding; dan pas een kwartier later opnieuw). */
    async get(): Promise<Buffer | null> {
      if (apk) return apk;
      if (pending) return pending;
      if (now() - failedAt < APK_RETRY_MS) return null;
      pending = download().finally(() => { pending = null; });
      return pending;
    },
  };
}

export type ApkSource = ReturnType<typeof createApkSource>;
