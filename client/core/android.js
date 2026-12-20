// De brug naar de Android-app. Draait de web-app in de Tickory-app voor Android, dan bestaat `window.TickoryAndroid`;
// daarlangs krijgt de app het sessietoken en hoort hij dat er iets aan taken of herinneringen is veranderd. De Android-app
// haalt die dan zelf op en plant de meldingen op het toestel in (zodat ze ook afgaan als de app dicht is).
// In een gewone browser bestaat de brug niet en doen alle aanroepen hier niets.

/** Het voorval waarmee de Android-app de uitkomst van "Nu bijwerken" doorgeeft (zie AppUpdateScript.kt). */
export const APP_UPDATE_EVENT = 'tickory-app-update';

/**
 * @param {object | undefined} [host] het object dat de Android-app aanbiedt (standaard `window.TickoryAndroid`)
 */
export function androidBridge(host = globalThis.window?.TickoryAndroid) {
  // Een fout in de brug mag de web-app nooit breken; aanroepen als methode, zodat Android het juiste object krijgt.
  const call = (name, ...args) => {
    try {
      return typeof host?.[name] === 'function' ? host[name](...args) : undefined;
    } catch {
      return undefined;
    }
  };
  return {
    /** true als de web-app in de Android-app draait. */
    available: Boolean(host),
    /** Geeft het sessietoken door (een lege tekst bij afmelden: de app wist dan token en geplande meldingen). */
    setSession: (token) => call('setSession', token ?? ''),
    /** Meldt dat taken of herinneringen zijn gewijzigd. */
    remindersChanged: () => call('remindersChanged'),
    /** Meldt dat iets is veranderd dat in de widgets van de Android-app staat (taken, projecten, volgorde); de app ververst ze. */
    widgetsChanged: () => call('widgetsChanged'),
    /**
     * @returns {{ notifications: boolean, exactAlarms: boolean, batteryOptimized: boolean, appVersion: string, urgent?: boolean, urgentBypassDnd?: boolean,
     *   alertPopup?: boolean, alertInsistent?: boolean, alertFullScreen?: boolean, alertOverlay?: boolean } | null}
     */
    status() {
      try {
        const raw = call('notificationStatus');
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : null;
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      }
    },
    requestNotificationPermission: () => call('requestNotificationPermission'),
    openNotificationSettings: () => call('openNotificationSettings'),
    openBatterySettings: () => call('openBatterySettings'),
    /** Kent de app dringende herinneringen? (Een oudere versie niet: dan staat de keuze er niet.) */
    canUrgent: () => typeof host?.setUrgentReminders === 'function',
    /** Dringende herinneringen aan of uit op dit toestel: klinken als een wekker tot je reageert. */
    setUrgentReminders: (on) => call('setUrgentReminders', Boolean(on)),
    /** Het scherm van Android voor het kanaal Dringende herinneringen ("Niet storen negeren"). */
    openUrgentSettings: () => call('openUrgentSettings'),
    // ---- losse herinneringen (Herinneringen, SPEC 5r): de pop-up over het scherm, zie AlertAlarm.kt ----
    /** Kent de app de pop-up van losse herinneringen? (Een oudere versie niet: dan staan de keuzes er niet.) */
    canAlertPopup: () => typeof host?.setAlertPopup === 'function',
    /** Losse herinneringen als pop-up over het scherm, ook vergrendeld (aan), of als gewone melding (uit). Alleen op dit toestel. */
    setAlertPopup: (on) => call('setAlertPopup', Boolean(on)),
    /** Het geluid blijft herhalen tot je reageert. Alleen op dit toestel. */
    setAlertInsistent: (on) => call('setAlertInsistent', Boolean(on)),
    /** Het scherm van Android om iets toe te staan: 'fullscreen' (schermvullende meldingen), 'overlay' (over andere apps) of 'channel' (geluid). */
    openAlertSettings: (which) => call('openAlertSettings', String(which)),
    changeServer: () => call('changeServer'),
    /** Kan de app zichzelf meteen bijwerken ("Nu bijwerken")? Een oudere versie van de app kan dat niet. */
    canUpdateAppNow: () => typeof host?.updateAppNow === 'function',
    /**
     * "Nu bijwerken": de app kijkt meteen bij de server of er een nieuwere app is en installeert die. Het antwoord komt als voorval
     * `tickory-app-update` op window, met `detail` { state, version, server } (zie core/updateNow.js); null als er niets terugkomt.
     * Bij state 'installing' sluit Android de app vlak daarna.
     * @returns {Promise<{ state: string, version: string | null, server: string | null } | null>}
     */
    updateAppNow(win = globalThis.window, timeoutMs = 120_000) {
      return new Promise((resolve) => {
        if (!win || typeof host?.updateAppNow !== 'function') { resolve(null); return; }
        let timer = null;
        const finish = (detail) => {
          win.removeEventListener(APP_UPDATE_EVENT, onEvent);
          clearTimeout(timer);
          resolve(detail && typeof detail === 'object' ? detail : null);
        };
        const onEvent = (e) => finish(e.detail);
        win.addEventListener(APP_UPDATE_EVENT, onEvent);
        timer = setTimeout(() => finish(null), timeoutMs);
        call('updateAppNow');
      });
    },
    /** Kan de app een bijlage zelf ophalen en aan een andere app geven? (Een oudere versie van de app kan dat niet.) */
    canOpenAttachments: () => typeof host?.openAttachment === 'function',
    /** Haalt een bijlage op en opent hem in een andere app (de app gebruikt zijn eigen sessietoken). */
    openAttachment: (id, name, mime) => call('openAttachment', id, name, mime),
    /** Haalt een bijlage op en laat de gebruiker kiezen waar hij wordt opgeslagen. */
    saveAttachment: (id, name, mime) => call('saveAttachment', id, name, mime),
    /** Kan de app een SSO-poging in de browser van het toestel openen? (Een oudere versie van de app kan dat niet.) */
    canOpenSignIn: () => typeof host?.openSignIn === 'function',
    /**
     * Opent het begin van een SSO-poging (een adres op de eigen server, /api/v1/auth/oidc/authorize?state=…) in de browser van het
     * toestel; de inlogdienst keert terug via tickory://oidc en de app laadt de web-app dan opnieuw met de uitkomst achter de #.
     */
    openSignIn: (url) => call('openSignIn', url),
    canSaveText: () => typeof host?.saveText === 'function',
    saveText: (name, mime, text) => call('saveText', name, mime, text),
    /** Een binair bestand (een zip van de export) opslaan, als base64. Een oudere versie van de app kan dat niet. */
    canSaveBase64: () => typeof host?.saveBase64 === 'function',
    saveBase64: (name, mime, base64) => call('saveBase64', name, mime, base64),

    // ---- herinneringen op een locatie (zie locationStatusText in core/places.js voor de vorm van de status) ----
    /**
     * Wat de locatiecontrole van de app nu doet, of null als de app er geen kent of de tekst onleesbaar is.
     * @returns {import('./places.js').LocationStatus | null}
     */
    locationStatus() {
      try {
        const raw = call('locationStatus');
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : null;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length > 0 ? parsed : null;
      } catch {
        return null;
      }
    },
    /** Zet de locatiecontrole aan en vraagt zo nodig de toestemmingen, met uitleg vooraf. Alleen na een tik van de gebruiker aanroepen. */
    requestLocationPermission: () => call('requestLocationPermission'),
    /** Zet de locatiecontrole aan of uit zonder iets te vragen (uit: alle controles stoppen). */
    setLocationEnabled: (on) => call('setLocationEnabled', Boolean(on)),
    /** Controleert nu één keer de positie (voor "Controleer nu"); de uitkomst staat daarna in locationStatus(). */
    checkLocationNow: () => call('checkLocationNow'),
    /**
     * Vraagt één keer de positie van het toestel (voor "gebruik mijn huidige positie"); het antwoord komt als voorval
     * `tickory-position` op window, met `detail` { lat, lon, accuracy } of { error: 'denied' | 'unavailable' | 'timeout' }.
     */
    requestCurrentPosition: () => call('requestCurrentPosition'),
    /** Opent de instellingen van de app in Android, waar de locatietoestemming te wijzigen is. */
    openLocationSettings: () => call('openLocationSettings'),
  };
}

/** Het taak-id uit de URL (`#task=<id>`), zoals de Android-app dat meegeeft als je op een melding tikt. Anders null. */
export function taskIdFromHash(hash) {
  const m = /^#task=([A-Za-z0-9_-]{8,40})$/.exec(hash ?? '');
  return m ? m[1] : null;
}

/**
 * Het venster "Taak toevoegen" openen vanuit een widget: `#add` (waar je nu bent), `#add=today` (met vandaag als datum) of
 * `#add=<project-id>` (in dat project). Geeft de context voor het venster terug (`{}` voor "waar je nu bent"), of null als
 * de URL hier niet over gaat. Een project dat de app niet kent, geeft `{}`.
 * @param {string | null | undefined} hash
 * @param {(id: string) => boolean} [knowsProject]
 */
export function addContextFromHash(hash, knowsProject = () => true) {
  const m = /^#add(?:=([A-Za-z0-9_-]{1,40}))?$/.exec(hash ?? '');
  if (!m) return null;
  if (!m[1]) return {};
  if (m[1] === 'today') return { due: 'today' };
  return knowsProject(m[1]) ? { projectId: m[1] } : {};
}

/**
 * Een vingerafdruk van alles wat in de widgets van de Android-app staat: van elke open taak de titel, datum, prioriteit,
 * plek, volgorde en labels, de namen van de projecten en labels, van de notities (de widget Notities) wat op een kaartje staat,
 * en wat een opgeslagen filter in een widget kan veranderen (de filters zelf, toewijzing, deadline, beschrijving en de
 * herinneringen). Verandert hij, dan moet de Android-app de widgets verversen.
 */
export function widgetFingerprint(view) {
  // de beschrijving telt alleen als een filter erin zoekt (zoek:/search:); anders verandert ze niets in een widget
  const searching = [...(view.filters?.values() ?? [])].some((f) => !f.is_deleted && /(?:zoek|zoeken|search)\s*:/iu.test(f.query ?? ''));
  const lines = [];
  for (const t of view.tasks.values()) {
    if (t.checked) continue;
    lines.push([
      t.id, t.content, t.due?.date ?? '', t.due?.recurrence ? 1 : 0, t.priority, t.project_id, t.section_id ?? '', t.parent_id ?? '', t.order_key,
      (t.labels ?? []).join(' '), t.assignee_id ?? '', t.deadline ?? '', searching ? `${(t.description ?? '').length}:${(t.description ?? '').slice(0, 64)}` : '',
    ].join(''));
  }
  const projects = [];
  for (const p of view.projects.values()) projects.push([p.id, p.name, p.parent_id ?? '', p.is_archived ? 1 : 0, p.order_key].join(''));
  const sections = [];
  for (const s of view.sections.values()) sections.push([s.id, s.name, s.order_key, s.is_archived ? 1 : 0].join(''));
  // notities: de kop, de lengte en het tijdstip van de laatste wijziging (de tekst zelf zou bij veel notities te groot worden),
  // vastgepind, archief, prullenbak en kleur
  const notes = [];
  for (const n of view.notes?.values() ?? []) {
    notes.push([n.id, n.title ?? '', (n.content ?? '').length, n.updated_at ?? '', n.is_pinned ? 1 : 0, n.is_archived ? 1 : 0, n.trashed_at ?? '', n.background ?? ''].join(''));
  }
  // filters in een widget: de filters zelf, de namen van de labels en de herinneringen ("heeft herinnering")
  const filters = [];
  for (const f of view.filters?.values() ?? []) filters.push([f.id, f.name, f.query, f.order_key].join(''));
  const labels = [];
  for (const l of view.labels?.values() ?? []) labels.push([l.id, l.name].join(''));
  const reminders = [];
  for (const r of view.reminders?.values() ?? []) reminders.push([r.id, r.task_id, r.type, r.due?.date ?? '', r.minute_offset ?? '', r.is_deleted ? 1 : 0].join(''));
  // je eigen volgorde in Vandaag (settings.day_order) en of Vandaag op de standaardsortering staat: de widget Vandaag volgt die
  const settings = [];
  for (const s of view.settings?.values() ?? []) settings.push([s.id, JSON.stringify(s.day_order ?? null), s.view_options?.today?.sort ?? ''].join(''));
  return [lines, projects, sections, notes, filters, labels, reminders, settings].map((list) => list.sort().join('')).join('');
}

/**
 * Een vingerafdruk van alles wat bepaalt wanneer er een melding komt: de eigen herinneringen en, van de taken waar ze bij
 * horen, de datum, de titel en of ze af zijn. Verandert de vingerafdruk, dan moet de Android-app opnieuw inplannen.
 */
export function reminderFingerprint(view, userId) {
  const lines = [];
  for (const r of view.reminders.values()) {
    if (r.owner_id && userId && r.owner_id !== userId) continue;
    const t = view.tasks.get(r.task_id);
    lines.push([r.id, r.type, r.minute_offset ?? '', r.due?.date ?? '', t ? `${t.due?.date ?? ''}|${t.checked ? 1 : 0}|${t.content}` : 'x', r.place_id ?? '', r.trigger ?? ''].join('\u0001'));
  }
  // de plaatsen horen erbij: een andere positie of straal verandert wanneer een locatieherinnering afgaat
  for (const p of view.places.values()) {
    if (p.owner_id && userId && p.owner_id !== userId) continue;
    lines.push(['place', p.id, p.name, p.lat, p.lon, p.radius].join('\u0001'));
  }
  // herinneringen op notities (de app plant ze zelf, zie NoteReminders.kt): het tijdstip, de herhaling, de prullenbak en de kop
  for (const n of view.notes?.values() ?? []) {
    if (!n.remind_at || (n.owner_id && userId && n.owner_id !== userId)) continue; // een gedeelde notitie: de herinnering is van de eigenaar
    lines.push(['note', n.id, n.remind_at, n.remind_repeat ?? '', n.trashed_at ? 1 : 0, n.title ?? '', (n.content ?? '').slice(0, 80)].join('\u0001'));
  }
  // losse herinneringen (de app plant ze zelf vanuit de regel, zie AlertReminders.kt): alles wat bepaalt wanneer en wat er afgaat
  for (const a of view.alerts?.values() ?? []) {
    if (a.owner_id && userId && a.owner_id !== userId) continue;
    lines.push(['alert', a.id, a.at, JSON.stringify(a.repeat ?? null), a.until ?? '', a.advance ?? '', a.skip_until ?? '', a.done_at ?? '',
      a.title ?? '', (a.description ?? '').slice(0, 200), (a.labels ?? []).join(',')].join('\u0001'));
  }
  // meldingen bij samenwerken: de app toont nieuwe als melding op het toestel en haalt gelezen weg (zie android/README.md)
  for (const n of view.notifications?.values() ?? []) {
    if (n.owner_id && userId && n.owner_id !== userId) continue;
    lines.push(['notification', n.id, n.is_read ? 1 : 0].join('\u0001'));
  }
  return lines.sort().join('\u0002');
}

/**
 * Houdt de Android-app op de hoogte van wat in de widgets staat: roept `bridge.widgetsChanged()` aan zodra de vingerafdruk
 * (zie widgetFingerprint) verandert, kort uitgesteld, zodat een reeks wijzigingen één melding geeft. Geeft een functie
 * terug om te stoppen.
 * @param {{ store: import('./store.js').Store, bridge: ReturnType<typeof androidBridge>, delayMs?: number,
 *           timers?: { setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout } }} options
 */
export function watchWidgets({ store, bridge, delayMs = 2000, timers = globalThis }) {
  if (!bridge.available) return () => {};
  let last = widgetFingerprint(store.view);
  let timer = null;
  const unsubscribe = store.subscribe(() => {
    const now = widgetFingerprint(store.view);
    if (now === last) return;
    last = now;
    if (timer !== null) timers.clearTimeout(timer);
    timer = timers.setTimeout(() => {
      timer = null;
      bridge.widgetsChanged();
    }, delayMs);
  });
  return () => {
    if (timer !== null) timers.clearTimeout(timer);
    unsubscribe();
  };
}

/**
 * Houdt de Android-app op de hoogte: roept `bridge.remindersChanged()` aan zodra de vingerafdruk verandert (kort
 * uitgesteld, zodat een reeks wijzigingen één melding geeft). Geeft een functie terug om te stoppen.
 * @param {{ store: import('./store.js').Store, bridge: ReturnType<typeof androidBridge>, delayMs?: number,
 *           timers?: { setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout } }} options
 */
export function watchReminders({ store, bridge, delayMs = 1500, timers = globalThis }) {
  if (!bridge.available) return () => {};
  let last = reminderFingerprint(store.view, store.userId);
  let timer = null;
  const unsubscribe = store.subscribe(() => {
    const now = reminderFingerprint(store.view, store.userId);
    if (now === last) return;
    last = now;
    if (timer !== null) timers.clearTimeout(timer);
    timer = timers.setTimeout(() => {
      timer = null;
      bridge.remindersChanged();
    }, delayMs);
  });
  return () => {
    if (timer !== null) timers.clearTimeout(timer);
    unsubscribe();
  };
}
