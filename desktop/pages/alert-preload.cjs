// De brug voor de pop-up van losse herinneringen (pages/alert.html, in de app zelf): de pagina vraagt wat er staat, kiest een knop
// (Sluiten, Sluimeren, Openen, Volgende overslaan, Afronden, Verwijderen) en zegt hoe hoog ze is. Verder niets.
const { contextBridge, ipcRenderer } = require('electron');

const ACTIONS = new Set(['dismiss', 'snooze', 'open', 'skip', 'complete', 'delete']);
let listener = null;
let pending = null; // een bijwerking die kwam voordat de pagina luisterde

contextBridge.exposeInMainWorld('TickoryAlert', {
  /** De teksten, het thema en wat er nu in de pop-up staat. */
  load: () => ipcRenderer.invoke('alert:load'),
  /** Een knop voor de melding met deze sleutel; `minutes` of `at` (ms) bij Sluimeren. Geeft { ok } of { ok: false, error }. */
  act: (action, key, extra = {}) => ipcRenderer.invoke('alert:act', {
    action: ACTIONS.has(action) ? action : '',
    key: String(key ?? '').slice(0, 200),
    minutes: Number.isInteger(extra?.minutes) ? extra.minutes : null,
    at: Number.isFinite(extra?.at) ? extra.at : null,
  }),
  /** Zo hoog is de inhoud (px): het venster past zich aan. */
  resize: (height) => ipcRenderer.send('alert:resize', Number.isFinite(height) ? Math.round(height) : 0),
  /** Er is iets veranderd (een nieuwe melding erbij, een herinnering gewijzigd). */
  onUpdate: (callback) => {
    listener = typeof callback === 'function' ? callback : null;
    if (listener && pending) {
      const data = pending;
      pending = null;
      listener(data);
    }
  },
});

ipcRenderer.on('alert:update', (_event, data) => {
  if (listener) listener(data);
  else pending = data;
});
