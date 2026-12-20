// "Nu bijwerken" in Instellingen: wat de melding daarna zegt.
//
// De knop synchroniseert meteen, laat de web-app kijken of er een nieuwe versie is, en in de Android-app kijkt de app bij de server of
// er een nieuwere app is en installeert die meteen (zie AppUpdater.updateNow in de Android-app). Vroeger synchroniseerde hij alleen,
// zonder iets te zeggen: dan leek het alsof hij niets deed.

import { t } from './i18n.js';

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const ver = (v) => (typeof v === 'string' && VERSION.test(v) ? v : null);

/**
 * De melding na "Nu bijwerken".
 * @param {{ state?: string, version?: string | null, server?: string | null } | null} app de uitkomst van de Android-app, of null
 *   (geen Android-app, een oudere app, of er kwam niets terug)
 * @param {boolean} synced of het synchroniseren lukte
 * @returns {{ text: string, error: boolean }}
 */
export function updateNowMessage(app, synced) {
  const version = ver(app?.version) ?? '';
  const server = ver(app?.server);
  const plain = () => (synced ? { text: t('updateNow.synced'), error: false } : { text: t('updateNow.offline'), error: true });
  switch (app?.state) {
    case 'installing': return { text: t('updateNow.installing', { version }), error: false };
    case 'latest': return version && server ? { text: t('updateNow.latest', { version, server }), error: false } : plain();
    case 'no_apk': return { text: t('updateNow.noApk', { version }), error: true };
    case 'other_signer': return { text: t('updateNow.otherSigner', { version }), error: true };
    case 'disabled': return { text: t('updateNow.disabled'), error: true };
    case 'offline': return { text: t('updateNow.offline'), error: true };
    case 'failed': return { text: t('updateNow.failed'), error: true };
    default: return plain();
  }
}
