// Tickory voor Windows: de web-app van je eigen Tickory-server in een eigen venster, gebouwd naar de desktop-app van Todoist (een
// Electron-schil om de web-app): een icoon in het systeemvak met Taak toevoegen, de taken van vandaag en de vaste overzichten; een
// globale sneltoets voor een los venster Taak toevoegen (Ctrl+Spatie) en een om Tickory te tonen (Win+Alt+S); een badge op de
// taakbalk als er taken voor vandaag zijn; herinneringen als meldingen van Windows met Voltooien en Uitstellen (en ook de
// herinneringen op notities, de meldingen bij samenwerken en het ochtendoverzicht en de avondreview); het hoofdmenu met
// zoomen, zwevend op voorgrond en terug/verder; en stille updates naar de versie van je server (de installer van de GitHub-release).
// Notities zitten in de web-app zelf.
//
// Veiligheid: de pagina's van de server draaien zonder Node (contextIsolation, sandbox); ze zien alleen window.TickoryDesktop
// (preload.cjs). Alleen de eigen server mag in het venster; andere adressen gaan naar de browser. Het sessietoken staat versleuteld
// (safeStorage, gekoppeld aan je Windows-account) en gaat alleen naar je eigen server.
import { app, BrowserWindow, Menu, Notification, Tray, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, powerMonitor, safeStorage, screen, session, shell } from 'electron';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, addAlertSnooze, addSnooze, loadSettings, markShown, normalizeShortcut, removeAlertSnooze, removeSnooze, settingsOf } from './lib/settings.mjs';
import { normalizeServer, sameOrigin } from './lib/server.mjs';
import { accountZone, overviewText, planAlertReminders, planAlertSnoozes, planNoteReminders, planOverviews, planReminders, planSnoozes, snoozeMs, todayItems } from './lib/reminderPlan.mjs';
import { activityText, decideInbox, inboxSnapshot } from './lib/inboxPlan.mjs';
import { OLD_SERVER_RESOURCES, RESOURCES, mergeSync, needsFull } from './lib/syncCache.mjs';
import { appMenu, trayMenu } from './lib/menuModel.mjs';
import { feedUrl, installNow, resumeHidden, updateTarget } from './lib/appUpdate.mjs';
import { KEYS, langOf, template, translator } from './lib/i18n.mjs';
import { alertToastXml, infoToastXml, noteToastXml, openUrl, parseActionUrl, reminderToastXml } from './lib/toast.mjs';
import { ACCENTS, BACKGROUND, appearanceOf, appearanceOrDefault, fromWeb, sameAppearance } from './lib/appearance.mjs';
import { popupView, skipTarget, skipUntilFor, snoozeChoices, whenText } from './lib/alertPopup.mjs';
import { epochToFloating } from './shared/reminders.js';
import { durationText, nextAlertAt } from './shared/alerts.js';
import { listenForChanges } from './shared/events.js';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const SYNC_EVERY_MS = 5 * 60 * 1000;
/** Na een seintje van de server even wachten (er komen er vaak een paar achter elkaar), en niet vaker dan dit. */
const LIVE_DELAY_MS = 1500;
/** Zo stelt de app zich voor aan de server: een seintje over een eigen wijziging (Voltooien in een melding) slaat hij over. */
const CLIENT_ID = `desktop-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
/** Het venster Taak toevoegen: breder dan de telefoonopmaak van de web-app (760 px), zodat het de kaart van een computer toont. */
const QUICK_W = 820;
const QUICK_H = 560;
const GUIDE_URL = 'https://wnijhof.github.io/tickory/';
const RELEASES_URL = 'https://github.com/WNijhof/tickory/releases';

app.setAppUserModelId('io.github.wnijhof.tickory.desktop'); // nodig voor meldingen van Windows
// Alleen bij het ontwikkelen (niet in de installer): een eigen gegevensmap, en een rooktest die schermafdrukken maakt en stopt.
const DEV_DATA = !app.isPackaged ? process.env.TICKORY_DESKTOP_DATA : undefined;
const DEV_SHOT = !app.isPackaged ? process.env.TICKORY_DESKTOP_SHOT : undefined;
if (DEV_DATA) app.setPath('userData', DEV_DATA);
// Draait Tickory al, dan gaat dit verzoek naar die (second-instance) en stopt deze tweede start meteen, zonder systeemvak,
// sneltoetsen of instellingen voor het opstarten aan te raken (zie whenReady).
const primary = app.requestSingleInstanceLock();
if (!primary) app.quit();

// ---------- instellingen en token ----------

const dataDir = () => app.getPath('userData');
const settingsFile = () => join(dataDir(), 'settings.json');
const tokenFile = () => join(dataDir(), 'session.bin');
let settings = settingsOf(null);
const saveSettings = (next) => {
  settings = settingsOf(next);
  mkdirSync(dataDir(), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
};
const loadToken = async () => {
  try {
    if (!existsSync(tokenFile()) || !(await safeStorage.isAsyncEncryptionAvailable())) return null;
    const { result } = await safeStorage.decryptStringAsync(readFileSync(tokenFile()));
    return /^[\x21-\x7e]{10,300}$/.test(result) ? result : null;
  } catch {
    return null;
  }
};
const saveToken = async (token) => {
  try {
    if (!token) rmSync(tokenFile(), { force: true });
    else if (await safeStorage.isAsyncEncryptionAvailable()) writeFileSync(tokenFile(), await safeStorage.encryptStringAsync(token));
  } catch { /* zonder versleuteling bewaren we het token niet (dan geen herinneringen na een herstart tot de web-app weer start) */ }
};

let lang = 'nl';
let t = translator(lang);

// ---------- vensters ----------

let main = null;
let quickAdd = null;
let pages = null;
let tray = null;
let quitting = false;
let syncData = null;
let token = null;
const timers = new Map();
/** Wanneer de app voor het laatst alles ophaalde (daarna alleen wat er veranderde, zie lib/syncCache.mjs). */
let lastFullAt = 0;
/** De meldingen bij samenwerken die nu in beeld staan (id → melding), om ze weg te halen als je ze elders leest. */
const activityShown = new Map();
/** Het seintje van de server dat er iets veranderd is (Server-Sent Events, zoals de web-app). */
let live = null;

const icon = () => nativeImage.createFromPath(join(here, 'assets', 'icon.png'));

/** Een venster tonen. In de rooktest buiten beeld en zonder focus, zodat wie op de pc werkt er geen last van heeft. */
function present(win) {
  if (DEV_SHOT) {
    win.setSkipTaskbar(true);
    win.setPosition(-6000, -6000);
    win.showInactive();
    return;
  }
  win.show();
  win.focus();
}
const webPreferences = (preload) => ({ preload, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true });

// ---------- thema (zie lib/appearance.mjs) ----------

/** De achtergrond van een venster: die van de web-app bij het gekozen thema (nativeTheme volgt de keuze, zie applyTheme). */
const windowBg = () => (nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light);

/** Zoals Todoist: de titelbalk in de kleur van de pagina (setAccentColor, alleen Windows), en de achtergrond bij het thema. */
function themed(win) {
  if (!win || win.isDestroyed() || win === quickAdd) return; // het venster Taak toevoegen is doorzichtig en zonder rand
  win.setBackgroundColor(windowBg());
  if (process.platform === 'win32') win.setAccentColor?.(windowBg());
}

/** Het bewaarde thema toepassen op Windows zelf (titelbalk, menu's, prefers-color-scheme in alle vensters) en op elk venster. */
function applyTheme() {
  nativeTheme.themeSource = appearanceOrDefault(settings.appearance).theme;
  for (const win of BrowserWindow.getAllWindows()) themed(win);
}

/** De vensters met de web-app (hoofdvenster, Taak toevoegen, extra vensters): alleen die van de eigen server. */
const webWindows = () => BrowserWindow.getAllWindows().filter((w) => w !== pages && !w.isDestroyed() && settings.server && sameOrigin(w.webContents.getURL(), settings.server));

/** Een nieuwe keuze bewaren, toepassen en aan de vensters met de web-app geven (behalve het venster waar hij vandaan kwam). */
function setAppearance(next, from = null) {
  saveSettings({ ...settings, appearance: next });
  applyTheme();
  for (const w of webWindows()) if (w.webContents !== from) w.webContents.send('desktop:appearance', next);
  if (pages && !pages.isDestroyed()) pages.webContents.send('pages:appearance', next); // de eigen Instellingen, als die open staan
}

/** Alleen de eigen server in het venster; links naar elders openen in de browser (zoals Todoist). */
function guard(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (settings.server && sameOrigin(url, settings.server)) {
      openWindow(url); // "Openen in nieuw venster"
    } else if (/^https?:\/\//.test(url) || url.startsWith('mailto:')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (settings.server && sameOrigin(url, settings.server)) {
      // inloggen via SSO: de inlogdienst staat op een ander adres en hoort niet in dit venster (met de brug naar de app)
      if (isSsoStart(url)) {
        event.preventDefault();
        openSignIn(url, win);
      }
      return;
    }
    event.preventDefault();
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
  });
}

// ---------- laden, ook als de server (nog) niet bereikbaar is ----------

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Wat te laden zodra de verbinding er weer is, per venster; na het ontwaken uit de slaapstand meteen. */
const retries = new Map();

/** De pagina zolang de server niet te bereiken is: een uitleg en een knop; het venster probeert het zelf elke tien seconden. */
function offlinePage(target) {
  const dark = nativeTheme.shouldUseDarkColors;
  const html = `<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`
    + `<title>Tickory</title><style>body{font-family:"Segoe UI",system-ui,sans-serif;background:${dark ? BACKGROUND.dark : BACKGROUND.light};color:${dark ? '#f2f2f2' : '#202020'};`
    + 'display:grid;place-items:center;min-height:90vh;margin:0;text-align:center}main{max-width:420px;padding:24px}h1{font-size:1.3rem}p{opacity:.8}'
    + `a{display:inline-block;margin-top:12px;padding:8px 18px;border-radius:8px;background:${dark ? '#2dd4bf' : '#0f766e'};color:${dark ? '#06201d' : '#fff'};text-decoration:none}</style>`
    + `<main><h1>${escapeHtml(t('offlineTitle'))}</h1><p>${escapeHtml(t('offlineText', { server: settings.server ?? '' }))}</p>`
    + `<a href="${escapeHtml(target)}">${escapeHtml(t('retry'))}</a></main></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * Een pagina van de eigen server in een venster laden. Lukt dat niet (net uit de slaapstand, wifi nog niet verbonden bij het
 * aanmelden, server uit), dan geen foutvenster maar een eigen pagina, en elke tien seconden (en na het ontwaken) opnieuw.
 */
function loadServer(win, url) {
  let timer = null;
  const retry = () => {
    clearTimeout(timer);
    timer = null;
    if (!win.isDestroyed()) win.loadURL(url).catch(() => {});
  };
  win.webContents.on('did-fail-load', (_event, code, _text, failedUrl, isMainFrame) => {
    // -3: afgebroken (een nieuwe navigatie, of de gebruiker zelf); alleen de pagina zelf telt, geen plaatje of script
    if (!isMainFrame || code === -3 || !settings.server || !sameOrigin(failedUrl, settings.server)) return;
    win.loadURL(offlinePage(url)).catch(() => {});
    clearTimeout(timer);
    timer = setTimeout(retry, 10_000);
  });
  win.webContents.on('did-finish-load', () => {
    if (settings.server && sameOrigin(win.webContents.getURL(), settings.server)) { clearTimeout(timer); timer = null; }
  });
  retries.set(win, () => { if (timer) retry(); });
  win.on('closed', () => { clearTimeout(timer); retries.delete(win); });
  win.loadURL(url).catch(() => {}); // de fout zelf handelt did-fail-load af
}

// ---------- inloggen via SSO ----------

/** Het begin van een SSO-poging op de eigen server (de web-app gaat erheen na /api/v1/auth/oidc/start). */
const isSsoStart = (url) => {
  try {
    return new URL(url).pathname === '/api/v1/auth/oidc/authorize';
  } catch {
    return false;
  }
};
let signIn = null;

/**
 * De inlogdienst in een eigen venster, zonder de brug naar de app (window.TickoryDesktop) en zonder de beperking tot de eigen
 * server: hij heeft zijn eigen adres, formulieren en doorverwijzingen. Komt hij terug op de eigen server met de uitkomst
 * (`/#oidc=…` of `/#oidc-error=…`), dan gaat het venster dicht en ronden het venster dat de poging begon dat af (het wisselt de
 * code in met het geheim dat het in localStorage bewaarde; beide vensters delen die opslag).
 */
function openSignIn(url, from) {
  signIn?.destroy();
  // het kleine venster Taak toevoegen verdwijnt zodra het de focus kwijt is: dan rondt het hoofdvenster het inloggen af
  const owner = from && !from.isDestroyed() && from !== quickAdd ? from : main;
  const win = new BrowserWindow({
    width: 560, height: 760, parent: owner ?? undefined, icon: icon(), title: t('signInTitle'), autoHideMenuBar: true, backgroundColor: windowBg(),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  signIn = win;
  themed(win);
  win.removeMenu();
  const finish = (target) => {
    let hash = '';
    try {
      const u = new URL(target);
      if (!settings.server || u.origin !== settings.server || !/^#(oidc|oidc-error)=/.test(u.hash)) return false;
      hash = u.hash;
    } catch {
      return false;
    }
    win.destroy();
    const back = owner && !owner.isDestroyed() ? owner : null;
    if (back) {
      back.loadURL(`${settings.server}/${hash}`).catch(() => {});
      present(back);
    } else {
      showMain(hash);
    }
    return true;
  };
  for (const name of ['will-redirect', 'will-navigate']) {
    win.webContents.on(name, (event, target) => {
      if (finish(target)) event.preventDefault();
      else if (!/^https?:\/\//.test(target)) event.preventDefault();
    });
  }
  win.webContents.on('did-navigate', (_event, target) => finish(target));
  win.webContents.setWindowOpenHandler(({ url: link }) => {
    if (/^https?:\/\//.test(link)) shell.openExternal(link);
    return { action: 'deny' };
  });
  win.on('closed', () => { if (signIn === win) signIn = null; });
  win.loadURL(url).catch(() => {});
}

function openWindow(url) {
  const win = new BrowserWindow({ width: 1100, height: 760, minWidth: 400, minHeight: 300, icon: icon(), backgroundColor: windowBg(), webPreferences: webPreferences(join(here, 'preload.cjs')) });
  themed(win);
  guard(win);
  loadServer(win, url);
  return win;
}

/** Wanneer het hoofdvenster voor het laatst de focus verloor: een klik op het systeemvak haalt de focus eerst weg. */
let mainBlurAt = 0;
/** Staat het hoofdvenster voor de gebruiker (zichtbaar en net nog actief)? Dan verbergt een klik op het systeemvak het. */
const mainInFront = () => Boolean(main?.isVisible() && !main.isMinimized() && (main.isFocused() || Date.now() - mainBlurAt < 400));
/** Heeft de web-app in het hoofdvenster ooit haar thema doorgegeven? Zo niet, dan is de server te oud voor de themakeuze. */
let mainLoaded = false;
let webAppearanceSeen = false;

function createMain({ hidden = false, hash = '' } = {}) {
  const b = settings.bounds;
  const onScreen = b && screen.getAllDisplays().some((d) => b.x < d.bounds.x + d.bounds.width && b.x + b.width > d.bounds.x && b.y < d.bounds.y + d.bounds.height && b.y + b.height > d.bounds.y);
  main = new BrowserWindow({
    ...(onScreen ? { x: b.x, y: b.y, width: b.width, height: b.height } : { width: 1200, height: 800 }),
    minWidth: 400, minHeight: 300, show: false, icon: icon(), title: 'Tickory', alwaysOnTop: settings.floatOnTop,
    backgroundColor: windowBg(),
    webPreferences: webPreferences(join(here, 'preload.cjs')),
  });
  themed(main);
  guard(main);
  const win = main;
  // de zoom hoort bij een geladen pagina (Chromium onthoudt hem per adres): na elke keer laden opnieuw zetten
  win.webContents.on('did-finish-load', () => {
    if (win.isDestroyed()) return;
    win.webContents.setZoomLevel(settings.zoom);
    if (settings.server && sameOrigin(win.webContents.getURL(), settings.server)) mainLoaded = true;
  });
  win.on('blur', () => { mainBlurAt = Date.now(); });
  // met een plek (#task=…, #view=…) meteen in het adres: een bericht vóór het laden zou verloren gaan
  loadServer(main, `${settings.server}/${hash}`);
  main.once('ready-to-show', () => {
    if (onScreen && b.maximized && !DEV_SHOT) main.maximize();
    if (!hidden) present(main);
  });
  const remember = () => {
    if (!main || main.isMinimized() || main.isFullScreen()) return;
    saveSettings({ ...settings, bounds: { ...main.getNormalBounds(), maximized: main.isMaximized() } });
  };
  main.on('resized', remember);
  main.on('moved', remember);
  main.on('maximize', remember);
  main.on('unmaximize', remember);
  main.on('close', (event) => {
    // zoals Todoist: sluiten laat Tickory in het systeemvak doorlopen (voor de herinneringen en de sneltoets), tenzij je dat uitzet;
    // dan sluit het hoofdvenster Tickory helemaal af
    if (quitting) return;
    if (settings.stayInTray) {
      event.preventDefault();
      main.hide();
    } else {
      quitting = true;
      setImmediate(() => app.quit());
    }
  });
  main.on('closed', () => { if (main === win) main = null; });
}

function showMain(hash = null) {
  if (!settings.server) return openPages('setup');
  if (!main) {
    createMain({ hash: hash ?? '' });
    hash = null; // zit al in het adres
  }
  if (main.isMinimized()) main.restore();
  present(main);
  // Instellingen geopend terwijl Tickory in het systeemvak zat: nu pas bij het hoofdvenster, anders valt het erachter
  if (pages && !pages.isDestroyed() && !pages.getParentWindow()) {
    pages.setParentWindow(main);
    present(pages);
  }
  if (!hash) return;
  // laadt het venster nog (of opnieuw, na geen verbinding), dan pas daarna: anders hoort de web-app het bericht niet
  const target = main;
  if (target.webContents.isLoading()) target.webContents.once('did-finish-load', () => { if (!target.isDestroyed()) target.webContents.send('desktop:navigate', hash); });
  else target.webContents.send('desktop:navigate', hash);
}

/** Het losse venster Taak toevoegen (globale sneltoets of het systeemvak): klein, bovenop, zonder rand; weg zodra je klaar bent. */
function showQuickAdd() {
  if (!settings.server) return showMain();
  if (!quickAdd) {
    quickAdd = new BrowserWindow({
      width: QUICK_W, height: QUICK_H, show: false, frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, alwaysOnTop: !DEV_SHOT, icon: icon(), transparent: true, backgroundColor: '#00000000', hasShadow: false,
      webPreferences: webPreferences(join(here, 'preload.cjs')),
    });
    guard(quickAdd);
    loadServer(quickAdd, `${settings.server}/?desktop=quickadd`);
    quickAdd.on('blur', () => quickAdd?.hide());
    quickAdd.on('closed', () => { quickAdd = null; });
  }
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const { x, y, width } = display.workArea;
  quickAdd.setBounds({ x: Math.round(x + (width - QUICK_W) / 2), y: Math.round(y + 100), width: QUICK_W, height: QUICK_H });
  const open = () => {
    present(quickAdd);
    quickAdd.webContents.send('desktop:quickadd-open');
  };
  if (quickAdd.webContents.isLoading()) quickAdd.webContents.once('did-finish-load', open);
  else open();
}

let pagesMode = null;
const pagesHeight = (mode) => (mode === 'setup' ? 520 : Math.min(960, screen.getPrimaryDisplay().workAreaSize.height - 40));

function openPages(mode) {
  if (pages) {
    // al open, maar voor iets anders (Instellingen open en dan Andere server…): hetzelfde venster met de andere inhoud
    if (pagesMode !== mode) {
      pagesMode = mode;
      pages.setResizable(true);
      pages.setSize(520, pagesHeight(mode));
      pages.setResizable(false);
      pages.loadFile(join(here, 'pages', 'prefs.html'), { query: { mode } });
    }
    if (pages.isMinimized()) pages.restore();
    present(pages);
    return;
  }
  pagesMode = mode;
  // Hoort bij het hoofdvenster (blijft er dan altijd boven) en doet mee met "altijd bovenop", anders valt het erachter.
  const owner = main && !main.isDestroyed() && main.isVisible() ? main : undefined;
  pages = new BrowserWindow({
    width: 520, height: pagesHeight(mode), resizable: false, show: false, minimizable: false, maximizable: false, icon: icon(), title: 'Tickory',
    parent: owner, alwaysOnTop: !!settings.floatOnTop && !DEV_SHOT,
    autoHideMenuBar: true, backgroundColor: windowBg(),
    webPreferences: { ...webPreferences(join(here, 'pages', 'pages-preload.cjs')), spellcheck: false },
  });
  themed(pages);
  pages.removeMenu();
  pages.loadFile(join(here, 'pages', 'prefs.html'), { query: { mode } });
  pages.on('closed', () => { pages = null; pagesMode = null; });
  pages.once('ready-to-show', () => present(pages));
  pages.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // alleen de eigen pagina: een bestand dat je op het venster sleept, laadt er niet in (met de brug naar de instellingen)
  pages.webContents.on('will-navigate', (event) => event.preventDefault());
}

// ---------- menu's ----------

function runMenu(id) {
  if (id === 'quickAdd') return showQuickAdd();
  if (id === 'show') return showMain();
  if (id.startsWith('nav:')) return showMain(`#view=${id.slice(4)}`);
  if (id.startsWith('task:')) return showMain(`#task=${id.slice(5)}`);
  switch (id) {
    case 'settings': return openSettings();
    case 'changeServer': return openPages('setup');
    case 'stayInTray': saveSettings({ ...settings, stayInTray: !settings.stayInTray }); return refreshMenus();
    case 'floatOnTop':
      saveSettings({ ...settings, floatOnTop: !settings.floatOnTop });
      main?.setAlwaysOnTop(settings.floatOnTop);
      pages?.setAlwaysOnTop(settings.floatOnTop);
      return refreshMenus();
    case 'newWindow': return settings.server && openWindow(`${settings.server}/`);
    case 'split': return showMain('#split'); // naast elkaar aan of uit (client/core/split.js)
    case 'reload': return focused()?.webContents.reload();
    case 'back': return focused()?.webContents.navigationHistory.goBack();
    case 'forward': return focused()?.webContents.navigationHistory.goForward();
    case 'resetZoom': return zoom(0, true);
    case 'zoomIn': return zoom(1);
    case 'zoomOut': return zoom(-1);
    case 'devTools': return focused()?.webContents.toggleDevTools();
    // de handleiding in de app (Instellingen › Handleiding); zonder server nog de website
    case 'guide': return settings.server ? showMain('#help') : shell.openExternal(GUIDE_URL);
    case 'changelog': return shell.openExternal(RELEASES_URL);
    case 'checkUpdates': return checkUpdates(true);
    case 'about': return dialog.showMessageBox({ title: t('about'), message: `Tickory ${app.getVersion()}`, detail: settings.server ?? '', icon: icon() });
    case 'clearData': return clearData();
    case 'quit': quitting = true; return app.quit();
    default: return undefined;
  }
}

const focused = () => BrowserWindow.getFocusedWindow() ?? main;
function zoom(step, reset = false) {
  const next = reset ? 0 : Math.max(-5, Math.min(5, settings.zoom + step));
  saveSettings({ ...settings, zoom: next });
  main?.webContents.setZoomLevel(next);
}

/** Van de gegevens (menuModel.mjs) naar een echt menu van Electron. */
function build(template) {
  const priorityIcon = (p) => {
    const colors = { 1: [209, 69, 59], 2: [235, 137, 9], 3: [36, 111, 224] };
    return dot(colors[p] ?? [153, 153, 153], 16);
  };
  return Menu.buildFromTemplate(template.map(function convert(item) {
    const out = { ...item };
    delete out.id;
    delete out.priority;
    delete out.overdue;
    if (item.submenu) out.submenu = item.submenu.map(convert);
    if (item.id) out.click = () => runMenu(item.id);
    if (item.id?.startsWith('task:')) out.icon = priorityIcon(item.priority);
    return out;
  }));
}

function refreshMenus() {
  Menu.setApplicationMenu(build(appMenu(t, { floatOnTop: settings.floatOnTop })));
  if (tray) {
    const today = syncData ? todayItems(syncData, epochToFloating(Date.now()).slice(0, 10)) : null;
    tray.setContextMenu(build(trayMenu(t, today, { stayInTray: settings.stayInTray, quickAddShortcut: settings.shortcuts.quickAdd })));
  }
}

/** Een gekleurde stip (voor de prioriteit in het menu en de badge op de taakbalk), zonder plaatje uit een bestand. */
function dot([r, g, b], size) {
  const buf = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c);
      const a = d <= c - 1.5 ? 255 : d <= c ? Math.round(255 * (c - d) / 1.5) : 0;
      const i = (y * size + x) * 4;
      buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = a; // BGRA
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function createTray() {
  tray = new Tray(icon().resize({ width: 16, height: 16 }));
  tray.setToolTip(t('tooltip'));
  tray.on('click', () => (mainInFront() ? main.hide() : showMain()));
  refreshMenus();
}

// ---------- sneltoetsen ----------

/** @returns {string[]} de sneltoetsen die niet geregistreerd konden worden (al in gebruik door een andere app) */
function registerShortcuts() {
  if (DEV_SHOT) return []; // in de rooktest geen sneltoetsen van Windows bezetten (wie op de pc werkt, merkt er anders iets van)
  globalShortcut.unregisterAll();
  const failed = [];
  const add = (accelerator, fn) => {
    if (!accelerator) return;
    try {
      if (!globalShortcut.register(accelerator, fn)) failed.push(accelerator);
    } catch {
      failed.push(accelerator);
    }
  };
  add(settings.shortcuts.quickAdd, showQuickAdd);
  add(settings.shortcuts.activate, () => (main?.isVisible() && !main.isMinimized() && main.isFocused() ? main.hide() : showMain()));
  return failed;
}

// ---------- herinneringen ----------

/** Een verzoek aan de server; `info.status` krijgt de HTTP-status (om een 400 van een oudere server te herkennen). */
async function api(path, body, info = null) {
  if (!settings.server || !token) return null;
  const used = token;
  const res = await fetch(`${settings.server}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${used}`, 'X-Client-Id': CLIENT_ID }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
  });
  if (info) info.status = res.status;
  // alleen afmelden als dit token nog geldt: intussen opnieuw ingelogd (een nieuw token) laat de nieuwe aanmelding staan
  if (res.status === 401) { if (token === used) setSession(''); return null; }
  return res.ok ? res.json() : null;
}

let refreshing = null;
let refreshAgain = false;

/**
 * De gegevens bijwerken en alles opnieuw plannen. De eerste keer (en af en toe, of met `full`) alles, daarna alleen wat er
 * veranderde. Loopt er al een ronde, dan volgt er direct na afloop nog één (een wijziging tijdens het ophalen blijft niet liggen).
 */
async function refreshReminders({ full = false } = {}) {
  if (refreshing) {
    refreshAgain = true;
    return refreshing;
  }
  refreshing = (async () => {
    try {
      const used = token;
      const whole = needsFull(syncData, lastFullAt, Date.now(), full);
      const body = (types) => ({ sync_token: whole ? '*' : syncData.sync_token, resource_types: types });
      const info = {};
      let data = await api('/api/v1/sync', body(RESOURCES), info);
      // een server van vóór 0.14 kent "alerts" niet en weigert dan het hele verzoek: dan zonder, zodat de rest gewoon werkt
      if (!data && info.status === 400 && token === used) data = await api('/api/v1/sync', body(OLD_SERVER_RESOURCES));
      if (!data || token !== used) return; // intussen afgemeld of als iemand anders aangemeld: dit antwoord hoort er niet meer bij
      const next = mergeSync(whole ? null : syncData, data);
      if (!next) return;
      if (data.full_sync) lastFullAt = Date.now();
      syncData = next;
      schedule();
      refreshMenus();
      showActivity();
      updateAlertWindow(); // een herinnering in de pop-up kan intussen gewijzigd zijn
    } catch { /* geen verbinding: de oude planning blijft staan, de volgende ronde probeert het opnieuw */ }
  })();
  try {
    await refreshing;
  } finally {
    refreshing = null;
  }
  if (refreshAgain) {
    refreshAgain = false;
    await refreshReminders();
  }
  return undefined;
}

/** Na een seintje van de server: even wachten (er komen er vaak een paar achter elkaar) en dan bijwerken. */
let liveTimer = null;
function refreshSoon() {
  if (liveTimer) return;
  liveTimer = setTimeout(() => {
    liveTimer = null;
    refreshReminders();
  }, LIVE_DELAY_MS);
}

/** Luisteren naar de server (opnieuw, na aanmelden of een andere server); zonder token of server: niet. */
function startLive() {
  live?.stop();
  live = null;
  if (!settings.server || !token) return;
  const base = settings.server;
  // (opnieuw) verbonden: misschien is de server net herstart na een update, dus ook kijken of er een nieuwere versie is
  live = listenForChanges({ getToken: () => (settings.server === base ? token : null), clientId: CLIENT_ID, onSyncNeeded: refreshSoon, onConnected: () => { refreshSoon(); checkUpdates(false); }, baseUrl: base });
}

function schedule() {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  if (!syncData) return;
  const now = Date.now();
  const plan = [
    ...planReminders(syncData, now, settings.shown), ...planSnoozes(syncData, settings.snoozes, now),
    ...planNoteReminders(syncData, now, settings.shown), ...planOverviews(syncData, now, settings.shown),
    ...planAlertReminders(syncData, now, settings.shown), ...planAlertSnoozes(syncData, settings.alertSnoozes, now),
  ];
  for (const r of plan) {
    const wait = Math.max(0, r.at - now);
    timers.set(r.key, setTimeout(() => fire(r), Math.min(wait, 2 ** 31 - 1)));
  }
}

/** Een melding van Windows met eigen XML (knoppen, blijven staan), of elders een gewone melding. */
function toast({ xml, title, body, onClick = null }) {
  if (!Notification.isSupported()) return null;
  const n = new Notification(process.platform === 'win32' ? { toastXml: xml } : { title, body });
  if (onClick) n.on('click', onClick);
  n.show();
  return n;
}

/** De meldingen bij samenwerken die nieuw zijn sinds de vorige keer (zie lib/inboxPlan.mjs). */
function showActivity() {
  const snapshot = inboxSnapshot(syncData);
  if (!snapshot) return;
  const appVisible = Boolean(main?.isVisible() && !main.isMinimized() && main.isFocused());
  const { show, cancel, next } = decideInbox(settings.inbox, snapshot, Date.now(), appVisible);
  for (const id of cancel) {
    activityShown.get(id)?.close();
    activityShown.delete(id);
  }
  if (JSON.stringify(next) !== JSON.stringify(settings.inbox)) saveSettings({ ...settings, inbox: next });
  for (const item of show) {
    const { title, lines } = activityText(item, t);
    const launch = openUrl({ notification: item.id });
    if (DEV_SHOT) {
      devNote({ kind: 'activity', id: item.id, title, lines, xml: infoToastXml({ title, lines, launch }) });
      continue;
    }
    const n = toast({ xml: infoToastXml({ title, lines, launch }), title, body: lines.join('\n'), onClick: () => showMain(`#notification=${item.id}`) });
    if (n) activityShown.set(item.id, n);
  }
}

/** In de rooktest: meldingen in een bestand in plaats van op het scherm (wie op de pc werkt, krijgt ze niet te zien). */
function devNote(entry) {
  const file = join(DEV_SHOT, 'notifications.json');
  mkdirSync(DEV_SHOT, { recursive: true });
  const list = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  list.push(entry);
  writeFileSync(file, JSON.stringify(list, null, 1));
}

function fire(r) {
  timers.delete(r.key);
  if (r.kind === 'alert') return fireAlert(r);
  if (r.snoozeId) saveSettings(removeSnooze(settings, r.snoozeId)); // een uitstel gaat één keer af
  else if (settings.shown.includes(r.key)) return;
  else saveSettings(markShown(settings, r.key));
  const time = r.moment.slice(11, 16);
  if (r.kind === 'overview') {
    // het ochtendoverzicht of de avondreview: geteld op het moment zelf, met wat er dan nog open staat
    const text = syncData ? overviewText(r.overview, syncData, r.moment.slice(0, 10), t) : null;
    if (!text) return undefined;
    const xml = infoToastXml({ title: text.title, lines: [text.body], launch: openUrl({ view: 'today' }) });
    if (DEV_SHOT) return devNote({ kind: 'overview', overview: r.overview, title: text.title, body: text.body, xml });
    toast({ xml, title: text.title, body: text.body, onClick: () => showMain('#view=today') });
    return undefined;
  }
  if (r.kind === 'note') {
    const xml = noteToastXml({ title: r.title, time, noteId: r.noteId, t });
    if (DEV_SHOT) return devNote({ kind: 'note-reminder', title: r.title, time, xml });
    toast({ xml, title: r.title, body: `${t('reminder')} · ${time}`, onClick: () => showMain(`#note=${r.noteId}`) });
    return undefined;
  }
  const xml = reminderToastXml({ title: r.title, time, taskId: r.taskId, reminderId: r.id, moment: r.moment, due: r.due ?? null, t });
  if (DEV_SHOT) return devNote({ kind: 'reminder', title: r.title, time, xml });
  toast({ xml, title: r.title, body: `${t('reminder')} · ${time}`, onClick: () => showMain(`#task=${r.taskId}`) });
  return undefined;
}

function note(text) {
  if (DEV_SHOT) return devNote({ kind: 'note', text });
  if (Notification.isSupported()) new Notification({ title: 'Tickory', body: text, silent: true }).show();
}

// ---------- losse herinneringen: de pop-up (zie lib/alertPopup.mjs en pages/alert.*) ----------

/**
 * De meldingen in de pop-up, de nieuwste eerst ("1 van 2"). Zoals in de Android-app en een herinneringen-app: een
 * herinnering komt over al je vensters heen, met geluid, en blijft staan tot je Sluiten of Sluimeren kiest.
 */
const alertQueue = [];
let alertWin = null;
let alertSeq = 0;
const ALERT_WIDTH = 440;

const nowFloating = () => epochToFloating(Date.now(), accountZone(syncData));

/** Een losse herinnering gaat af: de pop-up bovenop alle vensters, of (als die uit staat) een melding van Windows. */
function fireAlert(r) {
  if (r.snoozeId) saveSettings(removeAlertSnooze(settings, r.snoozeId)); // een sluimer gaat één keer af
  else if (settings.shown.includes(r.key)) return undefined;
  else saveSettings(markShown(settings, r.key));
  const alert = syncData?.alerts?.find((a) => a.id === r.alertId);
  if (!alert || alert.done_at) return undefined; // intussen verwijderd of afgerond (de planning was van daarvoor)
  const item = { key: r.key, alertId: r.alertId, advance: r.advance === true, title: r.title, moment: r.moment, occurrence: r.occurrence };
  if (DEV_SHOT) devNote({ kind: 'alert', key: r.key, title: r.title, advance: item.advance, popup: settings.alertPopup });
  if (settings.alertPopup) return pushAlert(item);
  const view = popupView(item, syncData, nowFloating(), lang, t);
  const lines = [view.header, view.when].filter(Boolean);
  const xml = alertToastXml({ title: view.title, lines, alertId: r.alertId, t });
  if (DEV_SHOT) return devNote({ kind: 'alert-toast', title: view.title, lines, xml });
  toast({ xml, title: view.title, body: lines.join('\n'), onClick: () => showMain(`#alert=${r.alertId}`) });
  return undefined;
}

/** Een melding bovenop de pop-up zetten (dezelfde melding van dezelfde herinnering vervangt de oude) en de pop-up tonen. */
function pushAlert(item) {
  const i = alertQueue.findIndex((x) => x.alertId === item.alertId && x.advance === item.advance && !x.test);
  if (i >= 0 && !item.test) alertQueue.splice(i, 1);
  alertQueue.unshift(item);
  showAlertWindow();
}

/** Wat de pagina krijgt: een volgnummer (een oudere stand tekent nooit over een nieuwere), of er net een bij kwam (geluid), en de meldingen. */
function alertPayload(fresh = false) {
  const now = nowFloating();
  return { seq: ++alertSeq, fresh, items: alertQueue.map((x) => ({ ...popupView(x, syncData, now, lang, t), test: x.test === true })) };
}

/** Na nieuwe gegevens: de pop-up bijwerken (een titel of herhaling kan intussen veranderd zijn). */
function updateAlertWindow() {
  if (alertWin && !alertWin.isDestroyed() && alertQueue.length > 0) alertWin.webContents.send('alert:update', alertPayload(false));
}

function showAlertWindow() {
  if (alertWin && !alertWin.isDestroyed()) {
    alertWin.webContents.send('alert:update', alertPayload(true));
    presentAlert();
    return;
  }
  // midden op het scherm waar de muis is, iets boven het midden
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const height = 380;
  alertWin = new BrowserWindow({
    width: ALERT_WIDTH, height, useContentSize: true,
    x: Math.round(area.x + (area.width - ALERT_WIDTH) / 2), y: Math.round(area.y + Math.max(20, (area.height - height) / 3)),
    frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, alwaysOnTop: true,
    show: false, icon: icon(), title: t('alertHeader'), backgroundColor: windowBg(),
    webPreferences: { ...webPreferences(join(here, 'pages', 'alert-preload.cjs')), spellcheck: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  const win = alertWin;
  // boven alles, ook boven een venster op volledig scherm
  win.setAlwaysOnTop(true, 'screen-saver');
  win.removeMenu();
  if (DEV_SHOT) win.webContents.setAudioMuted(true); // de rooktest maakt geen geluid
  win.loadFile(join(here, 'pages', 'alert.html'));
  win.once('ready-to-show', presentAlert);
  // dicht via Alt+F4: dan zijn de meldingen gezien
  win.on('closed', () => {
    if (alertWin === win) {
      alertWin = null;
      alertQueue.length = 0;
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
}

/**
 * De pop-up tonen zonder het toetsenbord over te nemen (wat je aan het typen was, komt niet in de pop-up terecht), bovenop alles, en
 * knipperend op de taakbalk. In de rooktest buiten beeld.
 */
function presentAlert() {
  const win = alertWin;
  if (!win || win.isDestroyed()) return;
  if (DEV_SHOT) {
    win.setSkipTaskbar(true);
    win.setPosition(-6000, -6000);
    win.showInactive();
    return;
  }
  if (!win.isVisible()) win.showInactive();
  win.setAlwaysOnTop(true, 'screen-saver');
  win.moveTop();
  win.flashFrame(true);
}

function closeAlertWindow() {
  alertQueue.length = 0;
  const win = alertWin;
  alertWin = null;
  if (win && !win.isDestroyed()) win.destroy();
}

/** Deze melding is afgehandeld (met `all`: alle meldingen van deze herinnering): de volgende, of de pop-up dicht. */
function finishAlert(item, all = false) {
  for (let i = alertQueue.length - 1; i >= 0; i -= 1) {
    if (alertQueue[i] === item || (all && alertQueue[i].alertId === item.alertId)) alertQueue.splice(i, 1);
  }
  if (alertQueue.length > 0) {
    updateAlertWindow();
  } else {
    // even wachten: het antwoord op de knop moet de pagina nog bereiken
    setTimeout(() => { if (alertQueue.length === 0) closeAlertWindow(); }, 50);
  }
  return { ok: true };
}

/** Een wijziging aan een herinnering naar de server (Volgende overslaan, Afronden, Verwijderen); true als het gelukt is. */
async function alertCommand(type, args) {
  const uuid = `tickory-d-${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  try {
    const res = await api('/api/v1/sync', { sync_token: '*', resource_types: ['settings'], commands: [{ type, uuid, args }] });
    return res?.sync_status?.[uuid] === 'ok';
  } catch {
    return false;
  }
}

/** Een knop in de pop-up. Geeft { ok } of { ok: false, error } (de pop-up blijft dan staan, met de reden). */
async function alertAct(item, req) {
  if (req.action === 'dismiss') return finishAlert(item);
  if (req.action === 'open') {
    finishAlert(item);
    showMain(item.test ? null : `#alert=${item.alertId}`);
    return { ok: true };
  }
  const today = nowFloating().slice(0, 10);
  const title = item.title || t('alertHeader');
  if (req.action === 'snooze') {
    const now = Date.now();
    const at = Number.isInteger(req.minutes) && req.minutes > 0 && req.minutes <= 7 * 1440 ? now + req.minutes * 60_000 : req.at;
    if (!Number.isFinite(at) || at <= now + 30_000 || at > now + 366 * 86_400_000) return { ok: false, error: t('alertTimePast') };
    if (!item.test) {
      const id = `a${randomUUID().replace(/-/g, '').slice(0, 24)}`;
      saveSettings(addAlertSnooze(settings, { id, alertId: item.alertId, advance: item.advance, occurrence: item.occurrence, at }));
      schedule();
    }
    note(t('alertSnoozedNote', { when: whenText(epochToFloating(at, accountZone(syncData)), today, lang), title }));
    return finishAlert(item);
  }
  if (!['skip', 'complete', 'delete'].includes(req.action)) return { ok: false };
  if (item.test) return finishAlert(item);
  const alert = syncData?.alerts?.find((a) => a.id === item.alertId);
  if (!alert) return { ok: false, error: t('alertGone') };
  let command;
  let change;
  let message;
  if (req.action === 'skip') {
    const target = skipTarget(alert, item);
    const skipUntil = target ? skipUntilFor(target) : null;
    if (!skipUntil) return { ok: false, error: t('alertFailed') };
    command = ['alert_update', { id: alert.id, skip_until: skipUntil }];
    change = (a) => ({ ...a, skip_until: skipUntil });
    const next = nextAlertAt({ ...alert, skip_until: skipUntil }, skipUntil);
    message = next ? t('alertSkipped', { when: whenText(next, today, lang) }) : t('alertDone', { title });
  } else if (req.action === 'complete') {
    const doneAt = new Date().toISOString();
    command = ['alert_update', { id: alert.id, done_at: doneAt }];
    change = (a) => ({ ...a, done_at: doneAt });
    message = t('alertDone', { title });
  } else {
    command = ['alert_delete', { id: alert.id }];
    change = () => null;
    message = t('alertDeleted', { title });
  }
  if (!(await alertCommand(...command))) return { ok: false, error: t('alertFailed') };
  // meteen zo plannen (ook de andere keren van deze herinnering); de verversing hieronder haalt de stand van de server
  if (syncData) {
    syncData = { ...syncData, alerts: syncData.alerts.map((a) => (a.id === alert.id ? change(a) : a)).filter(Boolean) };
    schedule();
  }
  for (const w of webWindows()) w.webContents.send('desktop:sync');
  finishAlert(item, req.action !== 'skip');
  note(message);
  refreshReminders();
  return { ok: true };
}

ipcMain.handle('alert:load', (event) => {
  if (!alertWin || event.sender !== alertWin.webContents) return null;
  const choices = snoozeChoices(Math.round(snoozeMs(syncData) / 60_000));
  return {
    lang,
    // de sjablonen: de pagina vult {i}, {n} en {duration} zelf in
    texts: Object.fromEntries(KEYS.filter((k) => k.startsWith('alert')).map((k) => [k, template(lang, k)])),
    accent: appearanceOrDefault(settings.appearance).accent,
    snooze: {
      standard: choices.standard, standardText: durationText(choices.standard, lang),
      others: choices.others.map((m) => ({ minutes: m, text: durationText(m, lang) })),
    },
    ...alertPayload(true),
  };
});
ipcMain.handle('alert:act', async (event, req) => {
  if (!alertWin || event.sender !== alertWin.webContents || !req || typeof req !== 'object') return { ok: false };
  const item = alertQueue.find((x) => x.key === req.key);
  if (!item) return { ok: false };
  return alertAct(item, req);
});
// de pagina zegt hoe hoog de kaart is: het venster past zich aan, binnen het scherm
ipcMain.on('alert:resize', (event, height) => {
  const win = alertWin;
  if (!win || win.isDestroyed() || event.sender !== win.webContents || !Number.isFinite(height) || height <= 0) return;
  const area = screen.getDisplayMatching(win.getBounds()).workArea;
  const h = Math.max(160, Math.min(Math.round(height), area.height - 40));
  const [w, now] = win.getContentSize();
  if (now === h && w === ALERT_WIDTH) return;
  // altijd de vaste breedte (niet de gemeten): buiten beeld (de rooktest) meldt Windows een iets andere maat, die zou zich opstapelen
  win.setContentSize(ALERT_WIDTH, h);
  if (DEV_SHOT) return;
  const b = win.getBounds();
  if (b.y + b.height > area.y + area.height) win.setPosition(b.x, Math.max(area.y, area.y + area.height - b.height - 20));
});

/** Instellingen › Meldingen in de web-app: zo ziet de pop-up eruit (met geluid), zonder dat er iets wordt gepland. */
function testAlert() {
  const moment = nowFloating();
  pushAlert({ key: `test|${randomUUID()}`, alertId: 'test', advance: false, title: t('alertTestTitle'), description: t('alertTestBody'), moment, occurrence: moment, test: true });
  return true;
}

/** Instellingen › Meldingen in de web-app: een testmelding, zoals een herinnering binnenkomt. */
function testNotification() {
  const title = t('testTitle');
  const body = t('testBody');
  const xml = infoToastXml({ title, lines: [body], launch: openUrl({ view: 'today' }) });
  if (DEV_SHOT) {
    devNote({ kind: 'test', title, body, xml });
    return true;
  }
  return toast({ xml, title, body, onClick: () => showMain() }) !== null;
}

async function handleAction(url) {
  const a = parseActionUrl(url);
  if (!a) return;
  if (a.action === 'quick-add') return showQuickAdd();
  if (a.action === 'open') {
    // de web-app zet een melding bij samenwerken op gelezen en opent wat erbij hoort (client/ui/inbox.js)
    if (a.notificationId) return showMain(`#notification=${a.notificationId}`);
    if (a.noteId) return showMain(`#note=${a.noteId}`);
    if (a.alertId) return showMain(`#alert=${a.alertId}`);
    if (a.view) return showMain(`#view=${a.view}`);
    return showMain(`#task=${a.taskId}`);
  }
  // gestart door de knop in een melding (Tickory was afgesloten): eerst de gegevens, voor de naam, de uitstelduur en de tijdzone
  if (!syncData && token) await refreshReminders();
  const title = syncData?.tasks?.find((x) => x.id === a.taskId)?.content ?? '';
  if (a.action === 'snooze') {
    // alleen op deze pc, zoals op Android: geen herinnering erbij op de server (die zou ook op de telefoon en in de browser afgaan)
    const id = `s${randomUUID().replace(/-/g, '').slice(0, 24)}`;
    saveSettings(addSnooze(settings, { id, taskId: a.taskId, reminderId: a.reminderId, at: Date.now() + snoozeMs(syncData), due: a.due ?? null }));
    schedule();
    note(t('snoozedNote', { title }));
    return;
  }
  // Met de datum die de taak had toen de melding verscheen (if_due): is een terugkerende taak intussen al afgevinkt (in de web-app, op
  // de telefoon), dan doet de server niets in plaats van ook de volgende keer af te vinken.
  const send = async (args) => {
    const uuid = `tickory-d-${randomUUID().replace(/-/g, '').slice(0, 24)}`;
    const res = await api('/api/v1/sync', { sync_token: '*', resource_types: ['settings'], commands: [{ type: 'task_complete', uuid, args }] });
    return res?.sync_status?.[uuid];
  };
  try {
    let status = await send(a.due ? { id: a.taskId, if_due: a.due } : { id: a.taskId });
    // een oudere server die if_due niet kent: dezelfde actie zonder (zoals de widget van de Android-app)
    if (a.due && status?.error_code === 'UNKNOWN_ARG') status = await send({ id: a.taskId });
    if (status !== 'ok') throw new Error('geweigerd');
    note(t('completedNote', { title }));
    // de web-app synchroniseert zelf (geen herladen: wat je daar aan het typen was, blijft staan)
    for (const w of webWindows()) w.webContents.send('desktop:sync');
    await refreshReminders();
  } catch {
    note(t('failedNote'));
  }
}

function setSession(next) {
  const changed = (next || null) !== token;
  token = next || null;
  saveToken(token);
  if (changed) {
    // een andere aanmelding: alles opnieuw ophalen, en de meldingen bij samenwerken van de vorige weg
    syncData = null;
    lastFullAt = 0;
    for (const n of activityShown.values()) n.close();
    activityShown.clear();
    closeAlertWindow(); // de pop-up hoort bij de vorige aanmelding
    startLive();
  }
  if (!token) {
    schedule();
    refreshMenus();
    main?.setOverlayIcon(null, '');
    return;
  }
  refreshReminders();
}

// ---------- updates (zie lib/appUpdate.mjs) ----------

/** Zo vaak kijkt de app hoe dan ook; daarnaast bij elke nieuwe verbinding met de server (die is net herstart: misschien bijgewerkt). */
const UPDATE_EVERY_MS = 60 * 60 * 1000;
/** Niet vaker dan dit (de verbinding kan een paar keer achter elkaar opnieuw opgaan). */
const UPDATE_AT_MOST_MS = 60 * 1000;
/** Mislukt het (de installer staat nog niet bij de release, geen verbinding), dan na zo lang opnieuw. */
const UPDATE_RETRY_MS = 15 * 60 * 1000;
const afterUpdateFile = () => join(dataDir(), 'after-update.json');

let updater = null;
let updateBusy = false;
let updateCheckedAt = 0;
let updateRetry = null;
/** De versie die gedownload klaarstaat om te installeren. */
let updateReady = null;
let installTimer = null;

/** De versie van de server (GET /api/v1/version, alleen met een aanmelding), of null. */
async function serverStatus() {
  if (!settings.server || !token) return null;
  const used = token;
  try {
    const res = await fetch(`${settings.server}/api/v1/version`, { headers: { Authorization: `Bearer ${used}`, 'X-Client-Id': CLIENT_ID }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 401) { if (token === used) setSession(''); return null; }
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/**
 * Heeft de server een nieuwere versie dan de app, dan die versie op de achtergrond downloaden en stil installeren zodra je de app niet
 * gebruikt. `manual`: via Help › Controleren op updates; dan met berichten, en meteen installeren.
 */
async function checkUpdates(manual = false) {
  const say = (message, type = 'info') => (manual ? dialog.showMessageBox({ type, title: t('updateTitle'), message }) : null);
  if (!app.isPackaged || DEV_SHOT) return say(t('upToDate', { version: app.getVersion() }));
  if (updateBusy) return manual ? say(t('updateBusy')) : null;
  if (!manual && Date.now() - updateCheckedAt < UPDATE_AT_MOST_MS) return null;
  updateBusy = true;
  updateCheckedAt = Date.now();
  clearTimeout(updateRetry);
  try {
    if (!token) return say(t('updateNeedsLogin'));
    const status = await serverStatus();
    if (!status) {
      updateRetry = setTimeout(() => checkUpdates(false), UPDATE_RETRY_MS);
      return say(t('updateError'), 'warning');
    }
    const target = updateTarget(status, app.getVersion());
    if (!target) return say(t('upToDate', { version: app.getVersion() }));
    if (updateReady !== target) {
      updater ??= require('electron-updater').autoUpdater;
      updater.autoDownload = false; // zelf downloaden: dan komt een fout hier terecht en niet als losse afwijzing
      updater.autoInstallOnAppQuit = true; // sluit je Tickory zelf af voordat het zover is, dan installeert hij bij het afsluiten
      updater.allowDowngrade = false;
      updater.setFeedURL({ provider: 'generic', url: feedUrl(target) });
      const result = await updater.checkForUpdates();
      if (!result?.isUpdateAvailable) throw new Error(`geen installer voor ${target}`);
      if (manual) say(t('updating', { version: target }));
      await updater.downloadUpdate();
      updateReady = target;
    }
    installWhenIdle(manual);
    return null;
  } catch {
    // meestal: de server is al bijgewerkt maar de installer van die versie staat nog niet op GitHub (die wordt apart gebouwd)
    updateRetry = setTimeout(() => checkUpdates(false), UPDATE_RETRY_MS);
    return say(t('updateError'), 'warning');
  } finally {
    updateBusy = false;
  }
}

/** Installeren als je de app niet gebruikt (lib/appUpdate.mjs); anders over een minuut opnieuw kijken. */
function installWhenIdle(now = false) {
  clearTimeout(installTimer);
  if (!updateReady || !updater) return;
  const windows = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
  const focused = windows.some((w) => w.isFocused());
  const visible = windows.some((w) => w.isVisible() && !w.isMinimized());
  if (!now && !installNow({ focused, visible, idleSeconds: powerMonitor.getSystemIdleTime() })) {
    installTimer = setTimeout(() => installWhenIdle(false), 60_000);
    return;
  }
  // na de herstart weer zoals nu: stond het hoofdvenster niet in beeld, dan start Tickory verborgen in het systeemvak
  try {
    writeFileSync(afterUpdateFile(), JSON.stringify({ hidden: !(main?.isVisible() && !main.isMinimized()), at: Date.now() }));
  } catch { /* dan start hij gewoon zichtbaar */ }
  quitting = true;
  updater.quitAndInstall(true, true); // stil (geen vensters van de installer), en daarna Tickory weer starten
}

/** Bij het opstarten: kwam deze start van een stille update terwijl Tickory verborgen was? Het briefje gaat daarna weg. */
function startsHiddenAfterUpdate() {
  let text = null;
  try {
    if (existsSync(afterUpdateFile())) {
      text = readFileSync(afterUpdateFile(), 'utf8');
      rmSync(afterUpdateFile(), { force: true });
    }
  } catch { /* geen briefje */ }
  return resumeHidden(text, Date.now());
}

async function clearData() {
  const { response } = await dialog.showMessageBox({ type: 'warning', title: t('clearData'), message: t('clearData'), detail: t('clearDataText'), buttons: [t('clear'), t('cancel')], defaultId: 1, cancelId: 1 });
  if (response !== 0) return;
  await session.defaultSession.clearStorageData(); // ook als het hoofdvenster dicht is: alle vensters delen deze sessie
  saveToken(null);
  saveSettings({ ...DEFAULTS, server: settings.server });
  app.relaunch();
  quitting = true;
  app.quit();
}

// ---------- berichten van de web-app en de eigen schermen ----------

/** Komt dit bericht van een pagina van de eigen server (het hoofdvenster, Taak toevoegen of een extra venster)? */
const fromServer = (event) => Boolean(settings.server && sameOrigin(event.sender.getURL(), settings.server));
// inloggen of afmelden kan in elk venster van de web-app (ze delen dezelfde opslag)
ipcMain.on('desktop:session', (event, value) => { if (fromServer(event)) setSession(value); });
let changedTimers = [];
ipcMain.on('desktop:reminders-changed', () => {
  // na 2 seconden, en voor de zekerheid nog eens na 15: is de sync van de web-app traag, dan mist de eerste ronde de wijziging
  for (const timer of changedTimers) clearTimeout(timer);
  changedTimers = [setTimeout(refreshReminders, 2000), setTimeout(refreshReminders, 15_000)];
});
ipcMain.on('desktop:badge', (event, count) => {
  if (event.sender !== main?.webContents || !main) return;
  // zoals Todoist: een stip op het icoon in de taakbalk als er taken voor vandaag zijn
  main.setOverlayIcon(count > 0 ? dot([211, 51, 34], 16) : null, t(count > 0 ? 'hasDueToday' : 'noDueToday'));
});
ipcMain.on('desktop:quickadd-close', (event) => {
  if (event.sender !== quickAdd?.webContents) return;
  quickAdd.hide();
  refreshReminders();
});
ipcMain.on('desktop:language', (_event, value) => {
  const next = value === 'nl' ? 'nl' : 'en';
  if (next === lang) return;
  lang = next;
  t = translator(lang);
  saveSettings({ ...settings, lang });
  refreshMenus();
});

// het thema van de web-app (Instellingen › Thema); `initial` bij het opstarten van een venster
ipcMain.on('desktop:appearance', (event, value) => {
  if (!fromServer(event)) return;
  webAppearanceSeen = true; // de web-app van de server kent de themakeuze van de desktop-app (vanaf 0.10.1)
  const { save, reply } = fromWeb(settings.appearance, value, value?.initial === true);
  if (save) setAppearance(save, event.sender);
  if (reply) event.sender.send('desktop:appearance', reply);
});

const pagesSender = (event) => pages && event.sender === pages.webContents;
ipcMain.handle('pages:load', (event) => {
  const mode = new URL(event.sender.getURL()).searchParams.get('mode') === 'setup' ? 'setup' : 'prefs';
  const keys = ['setupTitle', 'setupText', 'serverLabel', 'connect', 'serverError_empty', 'serverError_invalid', 'serverError_http', 'serverError_unreachable', 'settings',
    'shortcuts', 'quickAdd', 'show', 'shortcutHint', 'startup', 'openAtLogin', 'startMinimized', 'stayInTray', 'save', 'close', 'shortcutInvalid',
    'appearance', 'theme', 'theme_system', 'theme_light', 'theme_dark', 'accent', 'appearanceHint', 'appearanceOldServer', ...ACCENTS.map((a) => `accent_${a.name}`)];
  return {
    mode, lang, texts: Object.fromEntries(keys.map((k) => [k, t(k)])),
    accents: ACCENTS.map((a) => a.name),
    // het hoofdvenster liet de server zien, maar de web-app gaf nooit haar thema door: een server van vóór 0.10.1
    oldServer: mainLoaded && !webAppearanceSeen,
    settings: { server: settings.server, shortcuts: settings.shortcuts, openAtLogin: settings.openAtLogin, startMinimized: settings.startMinimized, stayInTray: settings.stayInTray, appearance: appearanceOrDefault(settings.appearance) },
  };
});
// het thema in de eigen Instellingen: werkt meteen, net als Weergave in de web-app
ipcMain.handle('pages:set-appearance', (event, value) => {
  const next = appearanceOf(value);
  if (!pagesSender(event) || !next) return { ok: false };
  if (!sameAppearance(next, settings.appearance)) setAppearance(next);
  return { ok: true };
});
ipcMain.handle('pages:set-server', async (_event, text) => {
  const { origin, error } = normalizeServer(text);
  if (error) return { ok: false, error };
  try {
    const res = await fetch(`${origin}/manifest.webmanifest`, { signal: AbortSignal.timeout(8000) });
    const manifest = res.ok ? await res.json() : null;
    if (!/tickory/i.test(String(manifest?.name ?? ''))) return { ok: false, error: 'unreachable' };
  } catch {
    return { ok: false, error: 'unreachable' };
  }
  const changed = origin !== settings.server;
  saveSettings({ ...settings, server: origin });
  if (changed) { setSession(''); main?.destroy(); main = null; quickAdd?.destroy(); quickAdd = null; }
  pages?.close();
  showMain();
  return { ok: true };
});
ipcMain.handle('pages:save', (_event, changes) => savePrefs(changes));

// ---------- Instellingen › Desktop-app in de web-app (zoals Todoist: alles in één instellingenscherm) ----------

/** Heeft de web-app in het hoofdvenster een eigen instellingenscherm met Desktop-app? (Een oudere server niet: dan het eigen venster.) */
let webSettingsReady = false;
ipcMain.on('desktop:settings-ready', (event) => { if (event.sender === main?.webContents) webSettingsReady = true; });
ipcMain.handle('desktop:get-settings', (event) => (fromServer(event) ? {
  shortcuts: settings.shortcuts, openAtLogin: settings.openAtLogin, startMinimized: settings.startMinimized, stayInTray: settings.stayInTray,
  server: settings.server, version: app.getVersion(), alertPopup: settings.alertPopup,
} : null));
// Instellingen › Meldingen: losse herinneringen als pop-up bovenop alle vensters (of als melding van Windows), en een test-pop-up
ipcMain.handle('desktop:set-alert-popup', (event, on) => {
  if (!fromServer(event)) return { ok: false };
  saveSettings({ ...settings, alertPopup: on === true });
  return { ok: true };
});
ipcMain.handle('desktop:test-alert', (event) => (fromServer(event) ? { ok: testAlert() } : { ok: false }));
ipcMain.handle('desktop:save-settings', (event, changes) => (fromServer(event) ? savePrefs(changes ?? {}) : { ok: false, error: 'forbidden' }));
ipcMain.on('desktop:change-server', (event) => { if (fromServer(event)) openPages('setup'); });
// Instellingen › Meldingen in de web-app: een testmelding, en de meldingen van Windows zelf (aan/uit, Niet storen)
ipcMain.handle('desktop:test-notification', (event) => (fromServer(event) ? { ok: testNotification() } : { ok: false }));
ipcMain.on('desktop:notification-settings', (event) => {
  if (fromServer(event) && process.platform === 'win32' && !DEV_SHOT) shell.openExternal('ms-settings:notifications');
});

/** Instellingen openen: in de web-app (alles bij elkaar, zoals Todoist), of het eigen venster als de server dat nog niet kent. */
function openSettings() {
  if (!settings.server || !main || !webSettingsReady) return openPages('prefs');
  showMain();
  const target = main;
  if (target.webContents.isLoading()) target.webContents.once('did-finish-load', () => { if (!target.isDestroyed()) target.webContents.send('desktop:open-settings'); });
  else target.webContents.send('desktop:open-settings');
  return undefined;
}

/** Sneltoetsen, opstarten en het systeemvak bewaren (uit de web-app of het eigen venster). */
function savePrefs(changes) {
  const sc = changes.shortcuts ?? {};
  // "ctrl+shift+a" mag: in de schrijfwijze van Electron ("Ctrl+Shift+A")
  const quickAddKey = normalizeShortcut(sc.quickAdd ?? '');
  const activateKey = normalizeShortcut(sc.activate ?? '');
  if (quickAddKey === null || activateKey === null) return { ok: false, error: 'shortcutInvalid' };
  const before = settings;
  saveSettings({ ...settings, shortcuts: { quickAdd: quickAddKey, activate: activateKey }, openAtLogin: changes.openAtLogin === true, startMinimized: changes.startMinimized === true, stayInTray: changes.stayInTray !== false });
  if (registerShortcuts().length > 0) {
    saveSettings({ ...settings, shortcuts: before.shortcuts });
    registerShortcuts();
    return { ok: false, error: 'shortcutInvalid' };
  }
  applyLoginItem();
  refreshMenus();
  return { ok: true };
}
ipcMain.on('pages:close', () => pages?.close());

function applyLoginItem() {
  if (DEV_SHOT) return; // in de rooktest niets aan het opstarten van Windows veranderen
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  app.setLoginItemSettings({ openAtLogin: settings.openAtLogin, args: settings.startMinimized ? ['--hidden'] : [] });
}

// ---------- opstarten ----------

const urlFromArgs = (argv) => argv.find((a) => a.startsWith('tickory://'));

app.on('second-instance', (_event, argv) => {
  const url = urlFromArgs(argv);
  if (url) handleAction(url);
  else showMain();
});
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { /* blijft draaien in het systeemvak */ });

app.whenReady().then(async () => {
  if (!primary) return; // een tweede start: die stopt (zie bovenaan)
  settings = loadSettings(() => (existsSync(settingsFile()) ? readFileSync(settingsFile(), 'utf8') : null));
  lang = langOf(settings.lang, app.getLocale());
  t = translator(lang);
  applyTheme();
  // "zoals het apparaat" en Windows wisselt tussen licht en donker: de achtergrond en titelbalk gaan mee
  nativeTheme.on('updated', () => { for (const win of BrowserWindow.getAllWindows()) themed(win); });
  // in de rooktest niets aan Windows veranderen: geen tickory://-koppeling, geen icoon, geen sneltoetsen, niet opstarten met Windows
  if (!DEV_SHOT) {
    if (process.defaultApp) app.setAsDefaultProtocolClient('tickory', process.execPath, [join(here)]);
    else app.setAsDefaultProtocolClient('tickory');
    createTray();
    registerShortcuts();
    applyLoginItem();
  }
  const afterHiddenUpdate = startsHiddenAfterUpdate(); // na een stille update die begon terwijl Tickory verborgen was: weer verborgen
  token = await loadToken();
  // tijdens het wachten op het token kan een tweede start of een melding het hoofdvenster al hebben geopend
  if (!settings.server) openPages('setup');
  else if (!main) createMain({ hidden: process.argv.includes('--hidden') || afterHiddenUpdate });
  const loaded = token ? refreshReminders() : Promise.resolve();
  startLive(); // een seintje van de server bij elke wijziging; de ronde van vijf minuten is de vangrails
  setInterval(() => refreshReminders(), SYNC_EVERY_MS);
  setInterval(() => checkUpdates(false), UPDATE_EVERY_MS);
  powerMonitor.on('resume', () => {
    live?.restart(); // de verbinding van vóór de slaapstand is waarschijnlijk dood
    refreshReminders();
    for (const retry of retries.values()) retry(); // een venster zonder verbinding: meteen opnieuw proberen
  });
  const startUrl = urlFromArgs(process.argv);
  if (startUrl) loaded.then(() => handleAction(startUrl)); // eerst de gegevens (de uitstelduur, de naam van de taak)
  // de eerste keer kijken gebeurt zodra de live-verbinding er is (onConnected); dit is voor als die er niet komt
  if (!DEV_SHOT) setTimeout(() => checkUpdates(false), 10_000);
  // de rooktest stopt altijd, ook als een schermafdruk mislukt (een venster zonder inhoud, zonder server)
  if (DEV_SHOT) smokeShots(DEV_SHOT).catch((e) => console.error('rooktest:', e)).finally(() => { quitting = true; app.quit(); });
});

/** De rooktest (alleen bij het ontwikkelen): het hoofdvenster, het systeemvakmenu als tekst, en het venster Taak toevoegen. */
async function smokeShots(dir) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  mkdirSync(dir, { recursive: true });
  await wait(6000);
  const devToken = process.env.TICKORY_DESKTOP_TOKEN;
  if (main && devToken) {
    await main.webContents.executeJavaScript(`localStorage.setItem('tickory.token', ${JSON.stringify(devToken)}); location.reload(); true`);
    await wait(6000);
  }
  if (main) {
    present(main);
    await wait(1500);
    writeFileSync(join(dir, 'main.png'), (await main.webContents.capturePage()).toPNG());
    writeFileSync(join(dir, 'main.json'), JSON.stringify({ url: main.webContents.getURL(), title: main.getTitle(), desktop: await main.webContents.executeJavaScript('Boolean(window.TickoryDesktop)') }));
  }
  if (pages) writeFileSync(join(dir, 'pages.png'), (await pages.webContents.capturePage()).toPNG());
  const menu = trayMenu(t, syncData ? todayItems(syncData, epochToFloating(Date.now()).slice(0, 10)) : null, { stayInTray: settings.stayInTray, quickAddShortcut: settings.shortcuts.quickAdd });
  writeFileSync(join(dir, 'tray.json'), JSON.stringify({ menu: menu.map((m) => m.label ?? m.type), shortcuts: settings.shortcuts, synced: Boolean(syncData) }, null, 1));
  if (settings.server) {
    showQuickAdd();
    await wait(5000);
    if (quickAdd) {
      writeFileSync(join(dir, 'quickadd.png'), (await quickAdd.webContents.capturePage()).toPNG());
      writeFileSync(join(dir, 'quickadd.json'), JSON.stringify(await quickAdd.webContents.executeJavaScript(`(() => { const d = document.querySelector('dialog[open]'); const r = d?.getBoundingClientRect(); return { url: location.href, quickadd: document.body.classList.contains('desktop-quickadd'), dialog: d ? d.className : null, rect: r ? [r.x, r.y, r.width, r.height] : null, me: Boolean(document.querySelector('#view-title')) }; })()`)));
    }
  }
  // een thema kiezen zoals in de eigen Instellingen (TICKORY_DESKTOP_APPEARANCE=dark:teal) of in Weergave van de web-app
  // (web:light:blue): gaan alle vensters mee?
  const look = process.env.TICKORY_DESKTOP_APPEARANCE?.split(':');
  if (look) {
    if (look[0] === 'web') {
      // via het echte scherm: Instellingen › Thema, dan het thema en de accentkleur aanklikken
      const js = (code) => main?.webContents.executeJavaScript(code);
      await js(`[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Instellingen') || b.textContent.includes('Settings'))?.click(); true`);
      await wait(800);
      await js(`document.querySelector('[data-fk="settings:appearance"]')?.click(); true`);
      await wait(800);
      await js(`document.querySelector('dialog[open] [data-role="theme-choice"] input[value=${JSON.stringify(look[1])}]')?.click(); document.querySelector('dialog[open] [data-role="accent-choice"] input[value=${JSON.stringify(look[2])}]')?.click(); true`);
    } else if (look[0] !== 'check') { // check: alleen kijken hoe het na het opstarten staat
      setAppearance(appearanceOf({ theme: look[0], accent: look[1] }));
    }
    await wait(1500);
    const read = (win) => win?.webContents.executeJavaScript(`({ theme: document.documentElement.dataset.theme ?? 'system', accent: document.documentElement.dataset.accent ?? 'teal', stored: localStorage.getItem('tickory.theme'), bg: getComputedStyle(document.body).backgroundColor })`);
    openPages('prefs');
    await wait(2500);
    writeFileSync(join(dir, 'appearance.json'), JSON.stringify({ pagesOwnedByMain: Boolean(pages && main && pages.getParentWindow() === main), settings: settings.appearance, themeSource: nativeTheme.themeSource, dark: nativeTheme.shouldUseDarkColors, main: await read(main), quickAdd: await read(quickAdd), pages: await pages?.webContents.executeJavaScript(`({ accent: document.documentElement.dataset.accent, theme: document.getElementById('theme')?.value, bg: getComputedStyle(document.body).backgroundColor })`) }, null, 1));
    if (main) writeFileSync(join(dir, 'main-themed.png'), (await main.webContents.capturePage()).toPNG());
    if (pages) writeFileSync(join(dir, 'prefs-themed.png'), (await pages.webContents.capturePage()).toPNG());
  }
  // Bestand › Instellingen: het volledige instellingenscherm van de web-app, met het onderdeel Desktop-app (TICKORY_DESKTOP_SETTINGS=1)
  if (process.env.TICKORY_DESKTOP_SETTINGS && main) {
    const js = (code) => main.webContents.executeJavaScript(code);
    runMenu('settings');
    await wait(2500);
    const opened = await js(`({ wide: Boolean(document.querySelector('dialog[open] .settings-wide')), desktopItem: Boolean(document.querySelector('dialog[open] [data-fk="settings:desktop"]')) })`);
    await js(`document.querySelector('dialog[open] [data-fk="settings:desktop"]')?.click(); true`);
    await wait(1500);
    const pane = await js(`({ title: document.querySelector('dialog[open] .settings-pane h2')?.textContent ?? null, quickAdd: document.querySelector('[data-fk="desktop-sc-quickadd"]')?.value ?? null, tray: document.querySelector('[data-fk="desktop-tray"]')?.checked ?? null })`);
    // een sneltoets in kleine letters bewaren: de app maakt er de schrijfwijze van Electron van
    await js(`(() => { const i = document.querySelector('[data-fk="desktop-sc-quickadd"]'); i.value = 'ctrl+alt+t'; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await wait(1500);
    const after = await js(`({ quickAdd: document.querySelector('[data-fk="desktop-sc-quickadd"]')?.value ?? null, saved: document.querySelector('.desktop-settings [role="status"]')?.textContent ?? null, error: document.querySelector('.desktop-settings .error')?.textContent ?? null })`);
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ webSettingsReady, pagesWindow: Boolean(pages), opened, pane, after, stored: settings.shortcuts }, null, 1));
    writeFileSync(join(dir, 'settings.png'), (await main.webContents.capturePage()).toPNG());
  }
  // Schermafdrukken van onderdelen van Instellingen (TICKORY_DESKTOP_PANES=general,reminders,appearance,desktop), om naast die
  // van Todoist te leggen; TICKORY_DESKTOP_SIZE=1920x861 zet het venster op die maat.
  const panes = (process.env.TICKORY_DESKTOP_PANES ?? '').split(',').filter((p) => /^[a-z]{2,20}$/.test(p));
  if (panes.length > 0 && main) {
    const size = /^(\d{3,4})x(\d{3,4})$/.exec(process.env.TICKORY_DESKTOP_SIZE ?? '');
    if (size) { main.setContentSize(Number(size[1]), Number(size[2])); await wait(800); }
    const js = (code) => main.webContents.executeJavaScript(code);
    if (!(await js(`Boolean(document.querySelector('dialog[open] .settings-wide'))`))) {
      runMenu('settings');
      await wait(2500);
    }
    for (const p of panes) {
      await js(`document.querySelector('dialog[open] [data-fk="settings:${p}"]')?.click(); true`);
      await wait(1800);
      writeFileSync(join(dir, `pane-${p}.png`), (await main.webContents.capturePage()).toPNG());
    }
  }
  // Meldingen (TICKORY_DESKTOP_NOTIFY=1): Instellingen › Herinneringen toont de uitleg van de desktop-app met een testmelding, en
  // daarna (terwijl de test op de server iets doet, zoals een ander lid dat een taak toewijst) wat de app heeft opgehaald en
  // gepland. De meldingen zelf staan in notifications.json (devNote).
  if (process.env.TICKORY_DESKTOP_NOTIFY && main) {
    const js = (code) => main.webContents.executeJavaScript(code);
    runMenu('settings');
    await wait(2500);
    await js(`document.querySelector('dialog[open] [data-fk="settings:reminders"]')?.click(); true`);
    await wait(2000);
    const pane = await js(`({ text: document.querySelector('dialog[open] .notify-device')?.textContent ?? null, test: Boolean(document.querySelector('[data-fk="notify-desktop-test"]')), windows: Boolean(document.querySelector('[data-fk="notify-desktop-windows"]')), buttons: [...document.querySelectorAll('dialog[open] .notify-device button')].map((b) => b.textContent) })`);
    await js(`document.querySelector('[data-fk="notify-desktop-test"]')?.click(); true`);
    await wait(1000);
    const said = await js(`document.querySelector('dialog[open] p[role="status"]')?.textContent ?? null`);
    writeFileSync(join(dir, 'notify-pane.png'), (await main.webContents.capturePage()).toPNG());
    await wait(Number(process.env.TICKORY_DESKTOP_NOTIFY_WAIT ?? 20_000));
    const now = Date.now();
    writeFileSync(join(dir, 'notify.json'), JSON.stringify({
      pane, said, synced: Boolean(syncData), live: Boolean(live), counts: syncData && Object.fromEntries(RESOURCES.map((k) => [k, syncData[k].length])),
      inbox: settings.inbox, shown: settings.shown,
      plan: syncData ? [...planNoteReminders(syncData, now, settings.shown), ...planOverviews(syncData, now, settings.shown)].map((r) => r.key) : null,
    }, null, 1));
  }
  // De pop-up van losse herinneringen (TICKORY_DESKTOP_ALERT=1): de test zette op de server een paar herinneringen die zo afgaan. Wacht
  // tot er twee in de pop-up staan, maakt schermafdrukken en drukt op de knoppen zoals iemand dat zou doen: de bovenste sluimeren, de
  // volgende overslaan (een herhaling) of sluiten, de keer die daarna komt verwijderen, en tot slot de test-pop-up. Alles in alert.json.
  if (process.env.TICKORY_DESKTOP_ALERT) {
    const log = [];
    const until = async (check, ms) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (check()) return true;
        await wait(250);
      }
      return false;
    };
    const page = (code) => alertWin?.webContents.executeJavaScript(code);
    const read = async (what) => {
      const view = await page(`(() => { const v = (id) => { const e = document.getElementById(id); return e && !e.hidden ? e.textContent : null; }; return {
        header: v('alert-header'), counter: v('alert-counter'), title: v('alert-title'), when: v('alert-when'), description: v('alert-description'),
        repeat: v('alert-repeat'), next: v('alert-next'), labels: v('alert-labels'), status: v('alert-status'), more: !document.getElementById('alert-more').hidden,
        menu: [...document.querySelectorAll('#alert-menu button')].filter((b) => !b.hidden).map((b) => b.textContent),
        actions: [...document.querySelectorAll('#alert-actions button')].map((b) => b.textContent),
        snooze: [...document.querySelectorAll('#alert-snooze-panel button')].map((b) => b.textContent),
        height: Math.round(document.getElementById('card').getBoundingClientRect().height) }; })()`).catch(() => null);
      log.push({ what, queue: alertQueue.map((x) => x.key), view, size: alertWin && !alertWin.isDestroyed() ? alertWin.getContentSize() : null });
      return view;
    };
    // een schermafdruk van een venster buiten beeld lukt soms niet meteen (UnknownVizError): opnieuw proberen, en anders verder
    const shot = async (name) => {
      for (let i = 0; i < 3; i += 1) {
        if (!alertWin || alertWin.isDestroyed()) return;
        try {
          alertWin.webContents.invalidate();
          await wait(300);
          writeFileSync(join(dir, `${name}.png`), (await alertWin.webContents.capturePage()).toPNG());
          return;
        } catch (e) {
          log.push({ what: `schermafdruk ${name} mislukt`, error: String(e) });
        }
      }
    };
    const click = async (selector) => { await page(`document.querySelector(${JSON.stringify(selector)}).click(); true`); await wait(700); };
    try {
    const arrived = await until(() => alertQueue.length >= 2 && alertWin && !alertWin.webContents.isLoading(), Number(process.env.TICKORY_DESKTOP_ALERT_WAIT ?? 150_000));
    log.push({ what: 'twee afgegaan', arrived, alwaysOnTop: alertWin?.isAlwaysOnTop() ?? null, frame: alertWin ? alertWin.getBounds() : null });
    if (arrived) {
      await wait(1200);
      await read('eerste');
      await shot('alert-1');
      // daarna elke pop-up op titel: overslaan (Planten), afronden (Stretchen), de vooraankondiging met het menu sluiten en de keer zelf
      // verwijderen (Vergadering); tot alles gedaan is
      const handled = new Set();
      const server = () => syncData?.alerts?.map((a) => ({ title: a.title, skip_until: a.skip_until, done_at: a.done_at, deleted: a.is_deleted === true }));
      for (let round = 0; round < 10 && handled.size < 5; round += 1) {
        if (!await until(() => alertQueue.length >= 1 && alertWin && !alertWin.webContents.isLoading(), Number(process.env.TICKORY_DESKTOP_ALERT_WAIT ?? 150_000))) break;
        await wait(1200);
        const view = await read(`pop-up ${round + 2}`);
        const title = view?.title ?? '';
        const advance = (view?.header ?? '').startsWith('Vooraankondiging');
        if (title === 'Pil innemen' && !handled.has('snooze')) {
          await click('#alert-snooze');
          await read('sluimeren open');
          await shot('alert-snooze');
          await click('#snooze-grid button[data-minutes="5"]');
          log.push({ what: 'na 5 minuten sluimeren', alertSnoozes: settings.alertSnoozes });
          handled.add('snooze');
        } else if (title === 'Planten water geven') {
          await click('#alert-more');
          await click('#menu-skip');
          await read('vraag overslaan');
          await shot('alert-confirm');
          await click('#confirm-ok');
          await wait(2500);
          log.push({ what: 'overgeslagen', server: server() });
          handled.add('skip');
        } else if (title === 'Stretchen') {
          await click('#alert-more');
          await click('#menu-complete');
          await read('vraag afronden');
          await click('#confirm-ok');
          await wait(2500);
          log.push({ what: 'afgerond', server: server() });
          handled.add('complete');
        } else if (title === 'Vergadering' && advance) {
          await shot('alert-2');
          await click('#alert-more');
          await read('menu');
          await shot('alert-menu');
          await click('#alert-dismiss');
          handled.add('advance');
        } else if (title === 'Vergadering') {
          await shot('alert-3');
          await click('#alert-more');
          await click('#menu-delete');
          await read('vraag verwijderen');
          await click('#confirm-ok');
          await wait(2500);
          log.push({ what: 'verwijderd', open: Boolean(alertWin), server: server() });
          handled.add('delete');
        } else {
          await click('#alert-dismiss');
        }
      }
      log.push({ what: 'klaar', handled: [...handled], queue: alertQueue.map((x) => x.key), open: Boolean(alertWin) });
    }
    // de test-pop-up uit Instellingen › Herinneringen
    testAlert();
    await until(() => alertWin && !alertWin.webContents.isLoading(), 10_000);
    await wait(1500);
    await read('test');
    await shot('alert-test');
    await click('#alert-dismiss');
    await wait(500);
    log.push({ what: 'test gesloten', open: Boolean(alertWin) });
    } catch (e) {
      log.push({ what: 'fout', error: String(e?.stack ?? e) });
    } finally {
      writeFileSync(join(dir, 'alert.json'), JSON.stringify(log, null, 1));
    }
  }
  // een knop uit een melding nabootsen (tickory://complete?… of tickory://snooze?…), na even wachten (zodat een herinnering kan afgaan)
  const action = process.env.TICKORY_DESKTOP_ACTION;
  if (action) {
    await wait(Number(process.env.TICKORY_DESKTOP_WAIT ?? 0));
    await handleAction(action);
    await wait(1500);
  }
  quitting = true;
  app.quit();
}
