// De teksten van de desktop-app zelf (menu's, systeemvak, meldingen), in het Nederlands en Engels.
// De web-app in het venster heeft haar eigen teksten.

const NL = {
  quickAdd: 'Taak toevoegen', show: 'Tickory tonen', settings: 'Instellingen', stayInTray: 'In systeemvak blijven draaien',
  changelog: 'Wat is er nieuw', quit: 'Tickory afsluiten', tooltip: 'Tickory', inbox: 'Inbox', today: 'Vandaag', upcoming: 'Aankomend',
  completed: 'Voltooid', notes: 'Notities', productivity: 'Productiviteit', moreToday: 'Nog {n} voor vandaag…', nothingToday: 'Niets voor vandaag',
  hasDueToday: 'Je hebt taken die vandaag af moeten zijn', noDueToday: 'Je hebt geen taken voor vandaag',
  file: 'Bestand', newWindow: 'Nieuw venster', edit: 'Bewerken', undo: 'Ongedaan maken', redo: 'Opnieuw', cut: 'Knippen', copy: 'Kopiëren', paste: 'Plakken',
  pasteAndMatchStyle: 'Plakken en stijl aanpassen', selectAll: 'Alles selecteren', view: 'Weergave', reload: 'Opnieuw laden', fullScreen: 'Schermvullende weergave',
  resetZoom: 'Werkelijke grootte', zoomIn: 'Inzoomen', zoomOut: 'Uitzoomen', devTools: 'Ontwikkelaarstools', back: 'Terug', forward: 'Verder', split: 'Naast elkaar (Ctrl+\\)',
  window: 'Venster', floatOnTop: 'Zwevend op voorgrond', minimize: 'Minimaliseren', help: 'Help', guide: 'Handleiding', checkUpdates: 'Controleren op updates',
  about: 'Over Tickory', complete: 'Voltooien', snooze: 'Uitstellen', reminder: 'Herinnering', changeServer: 'Andere server…',
  updateTitle: 'Update', updating: 'Tickory wordt bijgewerkt naar versie {version}, de versie van je server. De app start daarna vanzelf opnieuw.',
  updateBusy: 'Tickory is al aan het kijken of er een update is.', updateNeedsLogin: 'Log eerst in: Tickory werkt zichzelf bij naar de versie van je server.',
  upToDate: 'Je hebt versie {version}; je server heeft geen nieuwere. Tickory werkt zichzelf bij zodra je server is bijgewerkt.',
  updateError: 'Controleren op updates lukte niet. Tickory probeert het later vanzelf opnieuw.', clearData: 'Applicatiegegevens verwijderen',
  clearDataText: 'Weet je zeker dat je de applicatiegegevens wilt verwijderen? Je wordt afgemeld en de instellingen van deze app gaan terug naar de standaard.',
  setupTitle: 'Welkom bij Tickory', setupText: 'Vul het adres van je eigen Tickory-server in. Daarna log je in zoals in de browser.',
  serverLabel: 'Adres van de server', connect: 'Verbinden', serverError_empty: 'Vul een adres in.', serverError_invalid: 'Dit is geen geldig adres.',
  serverError_http: 'Een server buiten je eigen netwerk moet https gebruiken.', serverError_unreachable: 'Op dit adres is geen Tickory-server te bereiken.',
  shortcuts: 'Sneltoetsen', shortcutHint: 'Bijvoorbeeld Control+Space of Super+Alt+S. Leeg laten zet de sneltoets uit.', startup: 'Opstarten',
  openAtLogin: 'Tickory starten als Windows start', startMinimized: 'Daarbij geminimaliseerd starten (in het systeemvak)', save: 'Bewaren', close: 'Sluiten',
  shortcutInvalid: 'Een sneltoets klopt niet of is al in gebruik door een andere app.',
  cancel: 'Annuleren', clear: 'Verwijderen', completedNote: '"{title}" is afgevinkt', snoozedNote: 'Uitgesteld: "{title}"', failedNote: 'Dat lukte niet: geen verbinding met de server.',
  appearance: 'Thema', theme: 'Thema', theme_system: 'Zoals het apparaat', theme_light: 'Licht', theme_dark: 'Donker', accent: 'Accentkleur',
  accent_tomato: 'Tomaat', accent_teal: 'Zeegroen', accent_blue: 'Blauw', accent_indigo: 'Indigo', accent_violet: 'Paars', accent_rose: 'Roze',
  accent_orange: 'Oranje', accent_green: 'Groen', accent_graphite: 'Grafiet',
  appearanceHint: 'Werkt meteen, in alle vensters van Tickory en in de titelbalk. Dezelfde keuze als in Tickory onder Instellingen › Thema.',
  appearanceOldServer: 'Je server heeft een oudere versie van Tickory: het hoofdvenster volgt deze keuze pas als je de server bijwerkt (docker compose pull).',
  offlineTitle: 'Geen verbinding met je server', offlineText: 'Tickory kan {server} niet bereiken. Het venster probeert het vanzelf opnieuw.', retry: 'Opnieuw proberen',
  signInTitle: 'Inloggen bij Tickory',
  open: 'Openen', someone: 'Iemand',
  activity_assigned: '{actor} heeft je een taak toegewezen', activity_comment: '{actor} reageerde op een taak',
  activity_commentProject: '{actor} schreef een opmerking bij het project', activity_mention: '{actor} noemde je in een opmerking',
  activity_completed: '{actor} heeft je taak afgevinkt', activity_shared: '{actor} heeft je toegevoegd aan een project',
  activity_sharedNote: '{actor} heeft een notitie met je gedeeld', activity_other: '{actor} deed iets in een gedeeld project',
  morningTitle: 'Plan je dag', morningEmpty: 'Niets gepland voor vandaag', eveningTitle: 'Avondreview',
  todayOne: '{n} taak vandaag', todayOther: '{n} taken vandaag', leftOne: 'Nog {n} taak voor vandaag', leftOther: 'Nog {n} taken voor vandaag',
  withOverdue: '{today}, {n} over tijd',
  testTitle: 'Meldingen werken', testBody: 'Zo komt een herinnering van Tickory binnen.',
  alertHeader: 'Herinnering', alertAdvance: 'Vooraankondiging', alertAdvanceIn: 'Vooraankondiging · over {duration}',
  alertScheduled: 'Gepland voor {when}', alertRepeat: 'Herhaling: {rule}', alertUntil: 'tot en met {date}', alertNext: 'Volgende keer: {when}',
  alertLast: 'Dit was de laatste keer', alertLabels: 'Labels: {labels}', alertCounter: '{i} van {n}',
  alertSnooze: 'Sluimeren', alertDismiss: 'Sluiten', alertMore: 'Meer', alertOpen: 'Openen in Tickory', alertSkip: 'Volgende overslaan',
  alertComplete: 'Afronden (niet meer herhalen)', alertDelete: 'Verwijderen', alertSkipConfirm: 'De volgende keer ({when}) overslaan?',
  alertCompleteConfirm: 'Deze herinnering afronden? Hij herhaalt dan niet meer.', alertDeleteConfirm: 'Deze herinnering verwijderen?',
  alertSnoozeTitle: 'Sluimeren', alertSnoozeDefault: '{duration} (standaard)', alertSnoozeCustom: 'Tot een eigen tijd', alertSnoozeUntil: 'Sluimeren tot',
  alertBack: 'Terug', alertCancel: 'Annuleren', alertWorking: 'Bezig…',
  alertFailed: 'Dat lukte niet: geen verbinding met de server. Probeer het opnieuw, of doe het later in de app.',
  alertDone: 'Afgerond: "{title}"', alertSkipped: 'Overgeslagen. De volgende keer is {when}.', alertDeleted: 'Verwijderd: "{title}"',
  alertTimePast: 'Kies een tijd in de toekomst.', alertSnoozedNote: 'Gesluimerd tot {when}: "{title}"', alertGone: 'Deze herinnering is intussen verwijderd.',
  alertTestTitle: 'Zo ziet een herinnering eruit', alertTestBody: 'Een herinnering uit Herinneringen komt zo over al je vensters heen, met geluid. Sluimeren of Sluiten.',
};
const EN = {
  quickAdd: 'Add task', show: 'Show Tickory', settings: 'Settings', stayInTray: 'Keep running in the tray',
  changelog: "What's new", quit: 'Quit Tickory', tooltip: 'Tickory', inbox: 'Inbox', today: 'Today', upcoming: 'Upcoming',
  completed: 'Completed', notes: 'Notes', productivity: 'Productivity', moreToday: '{n} more for today…', nothingToday: 'Nothing for today',
  hasDueToday: 'You have tasks due today', noDueToday: 'You have no tasks for today',
  file: 'File', newWindow: 'New window', edit: 'Edit', undo: 'Undo', redo: 'Redo', cut: 'Cut', copy: 'Copy', paste: 'Paste',
  pasteAndMatchStyle: 'Paste and match style', selectAll: 'Select all', view: 'View', reload: 'Reload', fullScreen: 'Full screen',
  resetZoom: 'Actual size', zoomIn: 'Zoom in', zoomOut: 'Zoom out', devTools: 'Developer tools', back: 'Back', forward: 'Forward', split: 'Side by side (Ctrl+\\)',
  window: 'Window', floatOnTop: 'Float on top', minimize: 'Minimize', help: 'Help', guide: 'Guide', checkUpdates: 'Check for updates',
  about: 'About Tickory', complete: 'Complete', snooze: 'Snooze', reminder: 'Reminder', changeServer: 'Other server…',
  updateTitle: 'Update', updating: 'Tickory is being updated to version {version}, the version of your server. The app then restarts by itself.',
  updateBusy: 'Tickory is already checking for an update.', updateNeedsLogin: 'Sign in first: Tickory updates itself to the version of your server.',
  upToDate: 'You have version {version}; your server has no newer one. Tickory updates itself as soon as your server is updated.',
  updateError: 'Checking for updates did not work. Tickory tries again later by itself.', clearData: 'Clear application data',
  clearDataText: 'Are you sure you want to clear the application data? You will be signed out and the settings of this app go back to the default.',
  setupTitle: 'Welcome to Tickory', setupText: 'Enter the address of your own Tickory server. Then you sign in as in the browser.',
  serverLabel: 'Server address', connect: 'Connect', serverError_empty: 'Enter an address.', serverError_invalid: 'This is not a valid address.',
  serverError_http: 'A server outside your own network has to use https.', serverError_unreachable: 'There is no Tickory server at this address.',
  shortcuts: 'Shortcuts', shortcutHint: 'For example Control+Space or Super+Alt+S. Leave it empty to turn the shortcut off.', startup: 'Startup',
  openAtLogin: 'Start Tickory when Windows starts', startMinimized: 'Start minimized (in the tray)', save: 'Save', close: 'Close',
  shortcutInvalid: 'A shortcut is not valid or is already used by another app.',
  cancel: 'Cancel', clear: 'Clear', completedNote: '"{title}" completed', snoozedNote: 'Snoozed: "{title}"', failedNote: 'That did not work: no connection with the server.',
  appearance: 'Theme', theme: 'Theme', theme_system: 'Same as the device', theme_light: 'Light', theme_dark: 'Dark', accent: 'Accent colour',
  accent_tomato: 'Tomato', accent_teal: 'Teal', accent_blue: 'Blue', accent_indigo: 'Indigo', accent_violet: 'Violet', accent_rose: 'Rose',
  accent_orange: 'Orange', accent_green: 'Green', accent_graphite: 'Graphite',
  appearanceHint: 'Takes effect at once, in all Tickory windows and in the title bar. The same choice as in Tickory under Settings › Theme.',
  appearanceOldServer: 'Your server has an older version of Tickory: the main window follows this choice once you update the server (docker compose pull).',
  offlineTitle: 'No connection with your server', offlineText: 'Tickory cannot reach {server}. The window tries again by itself.', retry: 'Try again',
  signInTitle: 'Sign in to Tickory',
  open: 'Open', someone: 'Someone',
  activity_assigned: '{actor} assigned you a task', activity_comment: '{actor} commented on a task',
  activity_commentProject: '{actor} commented on the project', activity_mention: '{actor} mentioned you in a comment',
  activity_completed: '{actor} completed your task', activity_shared: '{actor} added you to a project',
  activity_sharedNote: '{actor} shared a note with you', activity_other: '{actor} did something in a shared project',
  morningTitle: 'Plan your day', morningEmpty: 'Nothing planned for today', eveningTitle: 'Evening review',
  todayOne: '{n} task today', todayOther: '{n} tasks today', leftOne: '{n} task left for today', leftOther: '{n} tasks left for today',
  withOverdue: '{today}, {n} overdue',
  testTitle: 'Notifications work', testBody: 'This is how a Tickory reminder arrives.',
  alertHeader: 'Reminder', alertAdvance: 'Advance notice', alertAdvanceIn: 'Advance notice · in {duration}',
  alertScheduled: 'Scheduled for {when}', alertRepeat: 'Repeat: {rule}', alertUntil: 'until {date}', alertNext: 'Next time: {when}',
  alertLast: 'This was the last time', alertLabels: 'Labels: {labels}', alertCounter: '{i} of {n}',
  alertSnooze: 'Snooze', alertDismiss: 'Dismiss', alertMore: 'More', alertOpen: 'Open in Tickory', alertSkip: 'Skip next',
  alertComplete: 'Complete (stop repeating)', alertDelete: 'Delete', alertSkipConfirm: 'Skip the next time ({when})?',
  alertCompleteConfirm: 'Complete this reminder? It will no longer repeat.', alertDeleteConfirm: 'Delete this reminder?',
  alertSnoozeTitle: 'Snooze', alertSnoozeDefault: '{duration} (default)', alertSnoozeCustom: 'Until a time you choose', alertSnoozeUntil: 'Snooze until',
  alertBack: 'Back', alertCancel: 'Cancel', alertWorking: 'Working…',
  alertFailed: 'That did not work: no connection with the server. Try again, or do it later in the app.',
  alertDone: 'Completed: "{title}"', alertSkipped: 'Skipped. The next time is {when}.', alertDeleted: 'Deleted: "{title}"',
  alertTimePast: 'Choose a time in the future.', alertSnoozedNote: 'Snoozed until {when}: "{title}"', alertGone: 'This reminder has been deleted in the meantime.',
  alertTestTitle: 'This is what a reminder looks like', alertTestBody: 'A reminder from Reminders appears on top of all your windows like this, with a sound. Snooze or Dismiss.',
};

/** De taal: wat je in de app koos, anders die van Windows (Nederlands bij nl-*, anders Engels). */
export const langOf = (chosen, locale) => chosen ?? (String(locale ?? '').toLowerCase().startsWith('nl') ? 'nl' : 'en');

export function translator(lang) {
  const table = lang === 'nl' ? NL : EN;
  return (key, vars = {}) => String(table[key] ?? EN[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
}

/** De tekst zelf, met {plekken} er nog in (voor een pagina die ze zelf invult, zoals de pop-up van een herinnering). */
export function template(lang, key) {
  const table = lang === 'nl' ? NL : EN;
  return String(table[key] ?? EN[key] ?? key);
}

export const KEYS = Object.freeze(Object.keys(NL));
export const KEYS_EN = Object.freeze(Object.keys(EN));
