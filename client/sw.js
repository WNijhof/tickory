// Service worker: bewaart de bestanden van de app, zodat die ook zonder verbinding opent.
// De gegevens zelf staan in IndexedDB; verzoeken naar /api/ gaan hier nooit doorheen.
//
// Werkwijze: antwoord meteen uit de bewaarde kopie en haal op de achtergrond de nieuwste versie op.
// Een wijziging in de app is daardoor na de eerstvolgende keer openen actief.
// Voeg je een bestand toe aan de app, zet het dan in SHELL (een test controleert dat de lijst compleet is).

const CACHE = 'tickory-v171';
const SHELL = [
  '/',
  '/app.css',
  '/search.css',
  '/dnd.css',
  '/templates.css',
  '/notes.css',
  '/alerts.css',
  '/patterns/code.svg',
  '/patterns/groceries.svg',
  '/patterns/music.svg',
  '/patterns/travel.svg',
  '/attachments.css',
  '/bulk.css',
  '/notify.css',
  '/roles.css',
  '/productivity.css',
  '/help.css',
  '/import.css',
  '/bottomnav.css',
  '/mobile.css',
  '/manifest.webmanifest',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/ui/app.js',
  '/ui/activity.js',
  '/ui/listOptionsDialog.js',
  '/ui/blockEditor.js',
  '/ui/markdown.js',
  '/ui/noteLook.js',
  '/ui/noteEditor.js',
  '/ui/noteFiles.js',
  '/ui/noteHistory.js',
  '/ui/noteImportDialog.js',
  '/ui/noteShare.js',
  '/core/noteImport.js',
  '/core/noteHistory.js',
  '/ui/notes.js',
  '/ui/alerts.js',
  '/ui/alertEditor.js',
  '/ui/exportDialog.js',
  '/ui/importDialog.js',
  '/ui/appearance.js',
  '/ui/accountDialogs.js',
  '/ui/attachments.js',
  '/ui/board.js',
  '/ui/bottomNav.js',
  '/ui/bulkDialogs.js',
  '/ui/calendar.js',
  '/ui/comments.js',
  '/ui/completed.js',
  '/ui/charts.js',
  '/ui/productivity.js',
  '/ui/help.js',
  '/ui/desktopSettings.js',
  '/core/help.js',
  '/core/toastTime.js',
  '/help/nl.js',
  '/help/en.js',
  '/ui/dom.js',
  '/ui/filterDialog.js',
  '/ui/filterHelp.js',
  '/ui/find.js',
  '/ui/findViews.js',
  '/ui/dragdrop.js',
  '/ui/icons.js',
  '/ui/inbox.js',
  '/ui/inboxSettings.js',
  '/ui/mentionPicker.js',
  '/ui/labelDialog.js',
  '/ui/miscDialogs.js',
  '/ui/projectDialog.js',
  '/ui/quickAdd.js',
  '/ui/quickHighlight.js',
  '/ui/quickSuggest.js',
  '/ui/generalDialog.js',
  '/ui/settingsMenu.js',
  '/ui/datePopup.js',
  '/shared/dayPrefs.js',
  '/shared/general.js',
  '/shared/version.js',
  '/core/quickSuggest.js',
  '/core/duplicate.js',
  '/core/emoji.js',
  '/core/timeline.js',
  '/ui/timeline.js',
  '/ui/swipe.js',
  '/core/swipe.js',
  '/ui/emojiPicker.js',
  '/ui/reminderUi.js',
  '/ui/repeatPicker.js',
  '/ui/inviteLinks.js',
  '/ui/updates.js',
  '/ui/placesUi.js',
  '/ui/render.js',
  '/ui/searchDialog.js',
  '/ui/selection.js',
  '/ui/shareDialog.js',
  '/ui/taskDialog.js',
  '/ui/taskMenu.js',
  '/ui/templateUi.js',
  '/ui/viewPrefs.js',
  '/ui/viewSwitch.js',
  '/core/access.js',
  '/core/actions.js',
  '/core/activity.js',
  '/core/android.js',
  '/core/attachments.js',
  '/core/attachmentsApi.js',
  '/core/auth.js',
  '/core/backRoute.js',
  '/core/backend.js',
  '/core/bottomNav.js',
  '/core/bulk.js',
  '/core/calendar.js',
  '/core/colors.js',
  '/core/commentText.js',
  '/core/completed.js',
  '/core/dateHint.js',
  '/core/dateNl.js',
  '/core/dnd.js',
  '/core/listOrder.js',
  '/core/dayOrder.js',
  '/core/sectionOrder.js',
  '/core/zipWrite.js',
  '/core/templateRows.js',
  '/ui/templateEditor.js',
  '/shared/dayOrder.js',
  '/core/events.js',
  '/core/filter.js',
  '/core/filterText.js',
  '/core/filterViews.js',
  '/core/fold.js',
  '/core/format.js',
  '/core/i18n.js',
  '/core/idb.js',
  '/core/imageResize.js',
  '/core/inverse.js',
  '/core/inbox.js',
  '/core/mentions.js',
  '/core/labelManage.js',
  '/core/messages.js',
  '/core/productivity.js',
  '/core/projectViews.js',
  '/core/push.js',
  '/core/qr.js',
  '/core/quickDates.js',
  '/core/sound.js',
  '/core/desktop.js',
  '/core/appUpdate.js',
  '/core/repeat.js',
  '/core/updates.js',
  '/core/updateNow.js',
  '/core/reminderText.js',
  '/core/places.js',
  '/core/quickadd.js',
  '/core/split.js',
  '/core/random.js',
  '/core/reducer.js',
  '/core/rowModel.js',
  '/core/search.js',
  '/core/duration.js',
  '/core/export.js',
  '/core/importPlan.js',
  '/core/todoistImport.js',
  '/core/dateEn.js',
  '/core/dateInput.js',
  '/core/dueCounts.js',
  '/core/zip.js',
  '/core/theme.js',
  '/core/share.js',
  '/core/voice.js',
  '/core/searchKeys.js',
  '/core/selection.js',
  '/core/listOptions.js',
  '/core/markdown.js',
  '/core/noteDoc.js',
  '/core/notes.js',
  '/core/alerts.js',
  '/core/selectors.js',
  '/core/shortcuts.js',
  '/core/sso.js',
  '/core/store.js',
  '/core/syncClient.js',
  '/core/templateFile.js',
  '/core/templates.js',
  '/core/starters/build.js',
  '/core/starters/en.js',
  '/core/starters/index.js',
  '/core/starters/nl.js',
  '/core/timeAgo.js',
  '/core/undo.js',
  '/i18n/en.js',
  '/i18n/nl.js',
  '/vendor/nlDatum.generated.js',
  '/shared/activity.js',
  '/shared/alerts.js',
  '/shared/attachments.js',
  '/shared/notifications.js',
  '/shared/orderKey.js',
  '/shared/password.js',
  '/shared/recurrence.js',
  '/shared/roles.js',
  '/shared/reminders.js',
  '/shared/places.js',
  '/shared/schema.js',
  '/shared/stats.js',
  '/shared/template.js',
  '/shared/notes.js',
  '/shared/text.js',
  '/shared/viewOptions.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

/**
 * Mag dit antwoord in de bewaarde kopie? Alleen een geslaagd antwoord van onszelf, en de app-pagina "/" alleen als het echte HTML
 * is (geen JSON of foutpagina van een tussenliggende dienst: die zou de app bij het volgende openen vervangen).
 */
function storable(key, response) {
  return response.ok && response.type === 'basic' && (key !== '/' || (response.headers.get('content-type') ?? '').startsWith('text/html'));
}

/**
 * Vult de bewaarde kopie aan als er bestanden ontbreken. Nodig omdat de kopie buiten de app om gewist kan worden:
 * door de browser bij ruimtegebrek, en door netwerkfilters als AdGuard, dat eigen code vóór elke service worker plakt
 * en daarmee alle caches wist bij de eerste start en na elke herstart van AdGuard.
 */
async function ensureShell() {
  const cache = await caches.open(CACHE);
  const have = new Set((await cache.keys()).map((request) => new URL(request.url).pathname));
  const missing = SHELL.filter((path) => !have.has(path));
  await Promise.all(missing.map(async (path) => {
    try {
      const response = await fetch(path, { cache: 'no-cache' });
      if (storable(path, response)) await cache.put(path, response);
    } catch { /* geen verbinding: volgende keer opnieuw */ }
  }));
}

self.addEventListener('message', (event) => {
  if (event.data === 'ensure-shell') event.waitUntil(ensureShell());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

/**
 * Wat deze service worker bewaart en teruggeeft: alleen de eigen bestanden uit SHELL, en voor een navigatie alleen de app-pagina "/".
 * Al het andere (een ander pad, de API, een link naar bijvoorbeeld /app.css) gaat gewoon naar het netwerk. Een navigatie naar een
 * ander bestand mag nooit de bewaarde app-pagina overschrijven: dat liet de app, na één klik op zo'n link, met een stylesheet
 * als pagina openen (en zonder verbinding zo blijven).
 * @returns {string | null} de sleutel in de bewaarde kopie, of null als dit verzoek niet van ons is
 */
function cacheKey(request, url) {
  if (request.method !== 'GET' || url.origin !== self.location.origin) return null;
  if (request.mode === 'navigate') return url.pathname === '/' ? '/' : null;
  return url.pathname !== '/' && SHELL.includes(url.pathname) ? url.pathname : null;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const key = cacheKey(request, new URL(request.url));
  if (key === null) return;
  const navigation = request.mode === 'navigate';

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(key);
    // De app-pagina halen we zonder zoekdeel op, zodat wat er na het vraagteken staat nooit in de bewaarde kopie terechtkomt.
    const fresh = fetch(navigation ? '/' : request)
      .then((response) => {
        if (storable(key, response)) cache.put(key, response.clone());
        return response;
      });
    if (navigation) event.waitUntil(ensureShell()); // bij elke start controleren of de kopie nog compleet is
    if (!cached) return fresh;
    event.waitUntil(fresh.catch(() => { /* geen verbinding: de bewaarde kopie volstaat */ }));
    return cached;
  })());
});

// ---------- meldingen (Web Push) ----------
// De server stuurt een versleuteld bericht; hier wordt het een melding. De paar woorden die daarbij horen staan hier zelf
// (de service worker kan de woordenlijsten van de app niet laden); het bericht zegt in welke taal dit apparaat werkt.

// De knop Uitstellen noemt de duur uit je instellingen ("Over 30 minuten", "In 1 hour"); een bericht zonder duur zegt 10 minuten.
function snoozeTitle(text, data) {
  const m = data && Number.isInteger(data.snooze_minutes) ? data.snooze_minutes : 10;
  if (m === 10) return text.snooze;
  const en = data && data.lang === 'en';
  const amount = m < 60 ? m : m < 1440 ? m / 60 : m / 1440;
  const unit = m < 60 ? (en ? 'minutes' : 'minuten') : m < 1440 ? (en ? (amount === 1 ? 'hour' : 'hours') : 'uur') : (en ? (amount === 1 ? 'day' : 'days') : (amount === 1 ? 'dag' : 'dagen'));
  return `${text.in} ${amount} ${unit}`;
}

const PUSH_TEXT = {
  nl: {
    reminder: 'Herinnering', complete: 'Voltooien', snooze: 'Over 10 minuten', in: 'Over', test: 'Meldingen werken', testBody: 'Zo komt een herinnering van Tickory binnen.', open: 'Openen', note: 'Notitie',
    advance: 'Vooraankondiging', at: 'om',
    assigned: '{actor} heeft je een taak toegewezen', comment: '{actor} reageerde op een taak', commentProject: '{actor} schreef een opmerking bij het project',
    mention: '{actor} noemde je in een opmerking', completed: '{actor} heeft je taak afgevinkt', shared: '{actor} heeft je toegevoegd aan een project',
    sharedNote: '{actor} heeft een notitie met je gedeeld', other: '{actor} deed iets in een gedeeld project', someone: 'Iemand',
  },
  en: {
    reminder: 'Reminder', complete: 'Complete', snooze: 'In 10 minutes', in: 'In', test: 'Notifications work', testBody: 'This is how a Tickory reminder arrives.', open: 'Open', note: 'Note',
    advance: 'Advance notice', at: 'at',
    assigned: '{actor} assigned you a task', comment: '{actor} commented on a task', commentProject: '{actor} commented on the project',
    mention: '{actor} mentioned you in a comment', completed: '{actor} completed your task', shared: '{actor} added you to a project',
    sharedNote: '{actor} shared a note with you', other: '{actor} did something in a shared project', someone: 'Someone',
  },
};
const ACTIVITY_KINDS = ['assigned', 'comment', 'mention', 'completed', 'shared'];
const SAFE_ID = /^[A-Za-z0-9_-]{8,40}$/;

/**
 * Een melding bij samenwerken (iemand wees je een taak toe, reageerde, noemde je, ...): de zin in de taal van dit apparaat,
 * de titel van de taak of het project, en het begin van de opmerking. Alles is tekst: een melding toont geen HTML.
 */
function activityNotification(data, text, base) {
  const kind = ACTIVITY_KINDS.includes(data.kind) ? data.kind : 'other';
  const note = typeof data.note_id === 'string' && SAFE_ID.test(data.note_id) ? data.note_id : null;
  const key = kind === 'comment' && !data.task_id ? 'commentProject' : kind === 'shared' && note ? 'sharedNote' : kind;
  const actor = typeof data.actor === 'string' && data.actor ? data.actor : text.someone;
  const title = typeof data.title === 'string' ? data.title : '';
  const lines = [title + (typeof data.project === 'string' && data.project ? ` · ${data.project}` : ''), typeof data.text === 'string' ? data.text : ''].filter(Boolean);
  const id = typeof data.id === 'string' && SAFE_ID.test(data.id) ? data.id : null;
  return {
    title: text[key].replace('{actor}', actor),
    options: {
      ...base,
      body: lines.join('\n'),
      tag: id ? `tickory-n-${id}` : 'tickory-n', // twee keer hetzelfde bericht geeft één melding
      data: { notificationId: id, taskId: typeof data.task_id === 'string' && SAFE_ID.test(data.task_id) ? data.task_id : null },
      actions: [{ action: 'open', title: text.open }],
    },
  };
}

/** Maakt van een bericht van de server de titel en opties van een melding. Onbekende of kapotte berichten: een neutrale melding. */
function notificationFor(data) {
  const text = PUSH_TEXT[data && data.lang] || PUSH_TEXT.nl;
  const base = { icon: '/icon-192.png', badge: '/icon-192.png', lang: data && data.lang === 'en' ? 'en' : 'nl' };
  if (data && data.type === 'activity') return activityNotification(data, text, base);
  if (data && data.type === 'note-reminder' && typeof data.note_id === 'string' && SAFE_ID.test(data.note_id)) {
    // een herinnering op een notitie: alleen openen (een notitie vink je niet af)
    const time = typeof data.moment === 'string' && data.moment.length >= 16 ? data.moment.slice(11, 16) : '';
    return {
      title: typeof data.title === 'string' && data.title ? data.title : text.note,
      options: {
        ...base,
        body: time ? `${text.reminder} · ${time}` : text.reminder,
        tag: `tickory-note-${data.note_id}-${data.moment}`,
        requireInteraction: true,
        data: { noteId: data.note_id },
        actions: [{ action: 'open', title: text.open }],
      },
    };
  }
  if (data && data.type === 'alert-reminder' && typeof data.alert_id === 'string' && SAFE_ID.test(data.alert_id)) {
    // een losse herinnering (Herinneringen, SPEC 5r): blijft staan tot je reageert, trilt en meldt zich opnieuw; alleen Openen
    // (sluimeren gebeurt per apparaat in de app, Klaar en Overslaan in het venster van de herinnering)
    const clock = (v) => (typeof v === 'string' && v.length >= 16 ? v.slice(11, 16) : '');
    const advance = data.advance === true;
    const time = clock(advance ? data.at : data.moment);
    const head = advance ? text.advance : text.reminder;
    const moment = typeof data.moment === 'string' ? data.moment.slice(0, 16) : '';
    return {
      title: typeof data.title === 'string' && data.title ? data.title : text.reminder,
      options: {
        ...base,
        body: time ? (advance ? `${head} · ${text.at} ${time}` : `${head} · ${time}`) : head,
        tag: `tickory-alert-${data.alert_id}-${advance ? 'a' : ''}${moment}`,
        requireInteraction: true,
        renotify: true,
        vibrate: [400, 200, 400, 200, 400],
        data: { alertId: data.alert_id },
        actions: [{ action: 'open', title: text.open }],
      },
    };
  }
  if (!data || data.type !== 'reminder' || typeof data.title !== 'string') {
    return { title: text.test, options: { ...base, body: text.testBody, tag: 'tickory-test' } };
  }
  const time = typeof data.time === 'string' && data.time.length >= 16 ? data.time.slice(11, 16) : '';
  return {
    title: data.title,
    options: {
      ...base,
      body: time ? `${text.reminder} · ${time}` : text.reminder,
      tag: `tickory-${data.id}-${data.moment}`, // dezelfde herinnering twee keer ontvangen geeft één melding
      requireInteraction: true,
      data: { taskId: data.task_id, complete: data.complete, snooze: data.snooze, message: data },
      // zonder token geen knop "Voltooien" (een lezer kan de taak niet afvinken; zie shared/roles.js)
      actions: [data.complete && { action: 'complete', title: text.complete }, { action: 'snooze', title: snoozeTitle(text, data) }].filter(Boolean),
    },
  };
}

self.addEventListener('push', (event) => {
  let data = null;
  try {
    data = event.data ? event.data.json() : null;
  } catch { /* geen leesbaar bericht: toon toch iets, een pushbericht zonder melding mag niet van de browser */ }
  const n = notificationFor(data);
  event.waitUntil(self.registration.showNotification(n.title, n.options));
});

self.addEventListener('notificationclick', (event) => {
  const d = event.notification.data || {};
  event.notification.close();
  if (event.action === 'complete' || event.action === 'snooze') {
    // De knop: zonder de app te openen. Lukt het niet (geen verbinding), dan komt de melding terug zodat je het opnieuw kunt proberen.
    event.waitUntil(
      fetch('/api/v1/push/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: d[event.action] }) })
        .then((res) => { if (!res.ok && res.status !== 400) throw new Error('mislukt'); })
        .catch(() => {
          const n = notificationFor(d.message);
          return self.registration.showNotification(n.title, n.options);
        }),
    );
    return;
  }
  // Tikken op de melding zelf (of op "Openen"): de app naar voren halen (of openen) bij de taak, of bij de melding bij samenwerken
  // (die zet de app dan op gelezen en opent wat erbij hoort, zie ui/inbox.js).
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find((c) => new URL(c.url).origin === self.location.origin);
    if (open) {
      await open.focus();
      if (d.notificationId) open.postMessage({ type: 'open-notification', id: d.notificationId });
      else if (d.noteId) open.postMessage({ type: 'open-note', id: d.noteId });
      else if (d.alertId) open.postMessage({ type: 'open-alert', id: d.alertId });
      else if (d.taskId) open.postMessage({ type: 'open-task', id: d.taskId });
      return;
    }
    await self.clients.openWindow(d.notificationId ? `/#notification=${d.notificationId}` : d.noteId ? `/#note=${d.noteId}` : d.alertId ? `/#alert=${d.alertId}` : d.taskId ? `/#task=${d.taskId}` : '/');
  })());
});
