// De app werkt zichzelf stil bij naar de versie van je server. Na een update van de server zou een oudere app (het hoofdproces met de
// herinneringen, het systeemvak en de meldingen) anders blijven draaien tot iemand zelf op "Herstarten" klikt; de web-app in het venster
// werkt zichzelf al bij (client/core/appUpdate.js). Hier alleen de regels, zonder Electron; main.mjs doet het werk.
//
// De installer komt van de GitHub-release met precies de versie van de server (electron-updater, provider "generic"): niet de
// nieuwste release, zodat de app en de server bij elkaar passen. Installeren gaat stil (zonder vensters van de installer) op een
// moment dat je de app niet gebruikt; daarna start Tickory vanzelf weer, verborgen als hij dat ook was.

import { compareVersions, isVersion } from '../shared/version.js';

export const RELEASES_DOWNLOAD = 'https://github.com/WNijhof/tickory/releases/download';

/** Na zo lang zonder muis of toetsenbord mag de app herstarten als het hoofdvenster in beeld staat (je bent even weg). */
export const IDLE_VISIBLE_S = 5 * 60;
/** Zo lang stil als alle vensters verborgen zijn: niet net op het moment dat je de sneltoets voor Taak toevoegen gebruikt. */
export const IDLE_HIDDEN_S = 30;

/**
 * De versie waar de app naartoe moet: die van de server (GET /api/v1/version), als die nieuwer is dan de app. Anders null
 * (zelfde versie, een oudere server, of geen bruikbaar antwoord).
 *
 * @param {{ version?: unknown } | null | undefined} status
 * @param {string} appVersion
 */
export function updateTarget(status, appVersion) {
  const version = typeof status?.version === 'string' ? status.version.trim().replace(/^v/, '') : '';
  if (!isVersion(version) || !isVersion(appVersion)) return null;
  return compareVersions(version, appVersion) > 0 ? version : null;
}

/** De map van die release op GitHub, met latest.yml en de installer (de feed van electron-updater). */
export const feedUrl = (version) => `${RELEASES_DOWNLOAD}/v${version}`;

/**
 * Mag de app nu stil herstarten om de update te installeren? Nooit terwijl je in een venster van Tickory werkt; staat er een venster
 * in beeld, dan pas als je een tijdje niets doet; zijn alle vensters verborgen (alleen het systeemvak), dan na een korte stilte.
 *
 * @param {{ focused: boolean, visible: boolean, idleSeconds: number }} state
 */
export function installNow({ focused, visible, idleSeconds }) {
  if (focused) return false;
  const idle = Number.isFinite(idleSeconds) ? idleSeconds : 0;
  return idle >= (visible ? IDLE_VISIBLE_S : IDLE_HIDDEN_S);
}

/** Hoe lang geleden de vorige herstart voor een update mag zijn om bij het opstarten nog mee te tellen (verborgen blijven). */
export const RESUME_WINDOW_MS = 10 * 60 * 1000;

/**
 * Het briefje dat de app voor de herstart achterlaat, gelezen bij het opstarten: moet het hoofdvenster verborgen blijven?
 * Alleen een vers briefje telt (een oud briefje van een mislukte installatie niet).
 *
 * @param {string | null} text de inhoud van het bestand
 * @param {number} now
 */
export function resumeHidden(text, now) {
  try {
    const v = JSON.parse(text ?? 'null');
    return Boolean(v && v.hidden === true && Number.isFinite(v.at) && now - v.at >= 0 && now - v.at < RESUME_WINDOW_MS);
  } catch {
    return false;
  }
}
