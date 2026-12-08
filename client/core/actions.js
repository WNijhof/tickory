// Handelingen van de gebruiker, vertaald naar commando's. Elk commando krijgt een eigen uuid (voor veilig
// herhalen) en nieuwe rijen krijgen hier al hun definitieve id en volgordesleutel, zodat alles offline werkt.

import { keyAfter, keysAfter } from '../../shared/orderKey.js';
import { planDuplicate } from './duplicate.js';
import { maxKey, scopeOf } from './reducer.js';
import { deepNormalize, nameKey, normalizeText } from '../../shared/text.js';
import { hasTime } from '../../shared/reminders.js';
import { PLACE_RADIUS_DEFAULT } from '../../shared/places.js';
import { settingsId } from '../../shared/schema.js';
import { ENTITIES, validateValue } from '../../shared/schema.js';
import { todayString } from './format.js';
import { projectDescendantIds } from './selectors.js';
import { cleanFileName } from '../../shared/attachments.js';
import { projectMoveCommands, taskMoveCommands } from './dnd.js';
import { inverseCommands } from './inverse.js';
import { randomUuid } from './random.js';
import { labelNamesOf, planTemplate, quotaProblem } from './templates.js';
import { importQuotaProblem, planImport } from './importPlan.js';

const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

/** Willekeurig id van 16 tekens (96 bits). */
export function newId() {
  let s = '';
  for (const b of crypto.getRandomValues(new Uint8Array(16))) s += ID_ALPHABET[b % 64];
  return s;
}

const isOwnLabel = (label, me) => !label.owner_id || !me || label.owner_id === me;
const byOrder = (a, b) => (a.order_key < b.order_key ? -1 : a.order_key > b.order_key ? 1 : a.id < b.id ? -1 : 1);

/**
 * @param {import('./store.js').Store} store
 * @param {{ requestSync?: () => void, makeId?: () => string, makeUuid?: () => string, undo?: ReturnType<typeof import('./undo.js').createUndo> }} [options]
 */
export function createActions(store, { requestSync = () => {}, makeId = newId, makeUuid = randomUuid, undo = null } = {}) {
  /** Zolang `track` loopt: de omgekeerde commando's van alles wat er in die tijd wordt verstuurd (zie hieronder). */
  let capture = null;
  const send = async (commands) => {
    // Alle tekst in NFC (zie shared/text.js), zodat wat hier optimistisch wordt getoond exact gelijk is aan wat de server bewaart.
    // `local` (alleen voor dit apparaat, bv. de rijen om een verwijdering terug te zetten) gaat mee in de wachtrij, maar nooit naar de server.
    const queued = commands.map((c) => ({ type: c.type, uuid: c.uuid ?? makeUuid(), args: deepNormalize(c.args), ...(c.local ? { local: c.local } : {}) }));
    if (capture && !capture.broken) {
      const inverse = inverseCommands(store.view, queued, { userId: store.userId, now: store.now(), makeId });
      if (inverse === null) capture.broken = true;
      else capture.parts.unshift(inverse);
    }
    await store.enqueue(queued);
    requestSync();
  };
  /**
   * Voert `fn` uit en legt de omgekeerde commando's van alles wat daarin wordt verstuurd op de stapel "ongedaan maken".
   * Geeft de stap terug (voor een melding met "Ongedaan maken"), of null als er niets te herstellen valt of het niet kan.
   */
  const track = async (label, fn) => {
    if (capture) return { result: await fn(), entry: null }; // geneste aanroep: de buitenste neemt het mee
    capture = { parts: [], broken: false };
    const mine = capture;
    let result;
    try {
      result = await fn();
    } finally {
      capture = null;
    }
    const commands = mine.parts.flat();
    const entry = !mine.broken && commands.length > 0 && undo ? undo.push({ label, commands }) : null;
    return { result, entry };
  };
  const endKey = (resource, entity, scope, exceptId = null) => keyAfter(maxKey(store.view[resource], scopeOf(entity, scope), exceptId));

  /**
   * Commando's om labels op naam te vinden of aan te maken. Geeft de id's terug in dezelfde volgorde.
   * `ownOnly`: alleen eigen labels gebruiken (een notitie is privé; het label van een ander op een gedeelde taak telt dan niet).
   */
  const labelCommands = (names, { ownOnly = false } = {}) => {
    const ids = [];
    const commands = [];
    const byName = new Map(); // nameKey -> id, voor alle opgegeven namen (ook de al bestaande)
    let last = maxKey(store.view.labels, (l) => isOwnLabel(l, store.userId));
    // Namen vergelijken via nameKey: hoofdletterongevoelig voor alle Unicode-letters ("Café" = "CAFÉ") en gelijk voor
    // de gewone en de ontleedde schrijfwijze van "é".
    // Een eigen label gaat voor; bestaat alleen het label van iemand anders (op een gedeelde taak), dan gebruiken we dat.
    const known = new Map();
    const me = store.userId;
    for (const l of [...store.view.labels.values()].sort((a, b) => Number(isOwnLabel(a, me)) - Number(isOwnLabel(b, me)))) {
      if (!ownOnly || isOwnLabel(l, me)) known.set(nameKey(l.name), l.id);
    }
    // nieuwe labels krijgen in één keer een reeks korte sleutels (keyAfter steeds op de vorige wordt bij honderden labels te lang)
    const fresh = [...new Set(names.map((raw) => normalizeText(raw).trim()).filter((name) => name && !known.has(nameKey(name))).map((name) => nameKey(name)))];
    let chained = last;
    const keyList = fresh.length <= 20 ? fresh.map(() => (chained = keyAfter(chained))) : keysAfter(last, fresh.length);
    const keys = new Map(fresh.map((key, i) => [key, keyList[i]]));
    for (const raw of names) {
      const name = normalizeText(raw).trim();
      if (!name) continue;
      let id = known.get(nameKey(name));
      if (!id) {
        id = makeId();
        commands.push({ type: 'label_add', args: { id, name, order_key: keys.get(nameKey(name)) } });
        known.set(nameKey(name), id);
      }
      byName.set(nameKey(name), id);
      if (!ids.includes(id)) ids.push(id);
    }
    return { ids, commands, byName };
  };

  // ---- herinneringen ----
  /** De instelling "automatische herinnering": zoveel minuten vóór een taak met een tijd; -1 = geen. */
  const autoReminder = () => store.view.settings.get(settingsId(store.userId))?.auto_reminder ?? 30;
  const isMine = (row) => !row.owner_id || !store.userId || row.owner_id === store.userId;
  const myReminders = (taskId) => [...store.view.reminders.values()].filter((r) => r.task_id === taskId && isMine(r));
  const sameReminder = (r, spec) => r.type === spec.type
    && (spec.type === 'location' ? r.place_id === spec.place_id && r.trigger === spec.trigger
      : spec.type === 'absolute' ? r.due?.date === spec.due.date : r.minute_offset === spec.minute_offset);
  const reminderCommand = (taskId, spec) => ({
    type: 'reminder_add',
    args: spec.type === 'location'
      ? { id: makeId(), task_id: taskId, type: 'location', place_id: spec.place_id, trigger: spec.trigger }
      : spec.type === 'absolute'
        ? { id: makeId(), task_id: taskId, type: 'absolute', due: { date: spec.due.date } }
        : { id: makeId(), task_id: taskId, type: 'relative', minute_offset: spec.minute_offset },
  });
  /** Bij een nieuwe taak: de herinneringen die zijn opgegeven, en anders de automatische als de taak een tijd heeft. */
  const remindersForNewTask = (taskId, due, given) => {
    if (given && given.length > 0) {
      // { type: 'auto' } ("met herinnering" zonder tijd, core/quickadd.js): de automatische herinnering uit de instellingen, en staat die
      // uit, dan 30 minuten; alleen bij een taak met een tijd (zonder tijd is er geen moment om vanaf te rekenen)
      const auto = autoReminder() >= 0 ? autoReminder() : 30;
      const specs = given.flatMap((spec) => (spec.type !== 'auto' ? [spec] : hasTime(due?.date) ? [{ type: 'relative', minute_offset: auto }] : []));
      const unique = specs.filter((spec, i) => specs.findIndex((x) => JSON.stringify(x) === JSON.stringify(spec)) === i); // "met herinnering" én !30m: één keer
      return unique.map((spec) => reminderCommand(taskId, spec));
    }
    const auto = autoReminder();
    return hasTime(due?.date) && auto >= 0 ? [reminderCommand(taskId, { type: 'relative', minute_offset: auto })] : [];
  };

  const updateCommands = (id, changes) => {
    const commands = [{ type: 'task_update', args: { id, ...changes } }];
    if (Object.hasOwn(changes, 'due')) {
      const before = hasTime(store.view.tasks.get(id)?.due?.date);
      const after = hasTime(changes.due?.date);
      const mine = myReminders(id).filter((r) => r.type !== 'location'); // een herinnering op een plek telt niet als tijdherinnering
      const auto = autoReminder();
      if (!before && after && mine.length === 0 && auto >= 0) commands.push(reminderCommand(id, { type: 'relative', minute_offset: auto }));
      if (before && !after) for (const r of mine) if (r.type === 'relative') commands.push({ type: 'reminder_delete', args: { id: r.id } });
    }
    return commands;
  };
  const completeCommand = (id) => {
    // Een terugkerende taak sturen we mee met de datum die we zagen (if_due): zo schuift hij niet twee keer door als de
    // widget van de Android-app of een ander apparaat hem tegelijk afvinkt.
    const task = store.view.tasks.get(id);
    const due = task?.due;
    // Bij "elke!" telt de volgende keer vanaf vandaag: de afzender geeft zijn eigen datum mee (zijn tijdzone). De datum kan dan
    // gelijk blijven (vroeg afgevinkt), dus gaat ook de teller mee die we zagen (if_count): zo telt dezelfde beurt maar één keer.
    const fromDone = due?.recurrence?.fromCompletion ? { completed_on: todayString(), if_count: task.completed_count ?? 0 } : {};
    return { type: 'task_complete', args: due?.recurrence ? { id, if_due: due.date, ...fromDone } : { id } };
  };

  return {
    // ---- ongedaan maken en bulkacties ----
    track,
    /** Legt een stap van de stapel terug: voert de omgekeerde commando's uit. Geeft false als de stap er niet meer was. */
    async runUndo(item) {
      if (!undo || !undo.takeItem(item)) return false;
      await send(item.commands);
      return true;
    },
    /** Voert de laatste stap van de stapel uit (Ctrl/Cmd+Z). Geeft de stap terug, of null als er niets is. */
    async undoLast() {
      const item = undo?.take() ?? null;
      if (item) await send(item.commands);
      return item;
    },
    /**
     * Stuurt een hele reeks commando's in één keer (één wachtrij-schrijfactie, één optimistische stap) en legt de omgekeerde
     * reeks op de stapel. `bulk` is een naam waaronder weigeringen van de server worden verzameld tot één melding (zie ui/app.js).
     * @returns {Promise<{ entry: object | null }>}
     */
    async batch(commands, { label, bulk = null } = {}) {
      const tagged = bulk ? commands.map((c) => ({ ...c, local: { ...(c.local ?? {}), bulk } })) : commands;
      const { entry } = await track(label, () => send(tagged));
      return { entry };
    },

    // ---- taken ----
    async addTask({ content, project_id, section_id = null, parent_id = null, newLabels = [], labels = [], reminders = null, ...rest }) {
      const id = makeId();
      const parent = parent_id ? store.view.tasks.get(parent_id) : null;
      const scope = { project_id, section_id: parent ? parent.section_id ?? null : section_id, parent_id };
      const extra = labelCommands(newLabels);
      const args = { id, project_id, content: content.trim(), ...rest, order_key: endKey('tasks', 'task', scope) };
      if (parent_id) args.parent_id = parent_id;
      else if (section_id) args.section_id = section_id;
      const allLabels = [...new Set([...labels, ...extra.ids])];
      if (allLabels.length > 0) args.labels = allLabels;
      await send([...extra.commands, { type: 'task_add', args }, ...remindersForNewTask(id, args.due ?? null, reminders)]);
      return id;
    },
    /**
     * Dupliceert een taak met zijn open subtaken, direct onder het origineel (core/duplicate.js); één stap om ongedaan te maken.
     * Een kopie met een tijd krijgt de automatische herinnering, zoals een nieuwe taak.
     * @returns {Promise<{ ok: true, id: string, entry: object | null } | { ok: false, reason: 'missing' | 'too_many' }>}
     */
    async duplicateTask(id, { label = '' } = {}) {
      const plan = planDuplicate(store.view, id, { makeId });
      if (!plan.ok) return plan;
      const reminders = plan.copies.flatMap((c) => remindersForNewTask(c.id, c.due, null));
      const { entry } = await track(label, () => send([...plan.commands, ...reminders]));
      return { ok: true, id: plan.id, entry };
    },
    /**
     * Wijzigt een taak. Verandert de datum, dan volgen de herinneringen zoals in Todoist: krijgt de taak een tijd en heb
     * je er nog geen herinnering bij, dan komt de automatische erbij; verdwijnt de tijd, dan vervallen je herinneringen
     * "vooraf" (een herinnering op een eigen datum en tijd blijft staan).
     */
    async updateTask(id, changes) {
      await send(updateCommands(id, changes));
    },
    /** De commando's van `updateTask` zonder ze te versturen (voor bulkacties, zie core/bulk.js). */
    planUpdateTask: updateCommands,
    /** De commando's om een taak af te vinken, zonder ze te versturen. */
    planComplete: completeCommand,
    /** Labels op naam vinden of aanmaken: `{ ids, commands }` (de commando's maken de ontbrekende labels aan). */
    resolveLabels: labelCommands,
    /**
     * Voegt een herinnering toe: `{ type: 'relative', minute_offset }`, `{ type: 'absolute', due: { date } }` of
     * `{ type: 'location', place_id, trigger: 'enter' | 'leave' }`.
     * Bestaat precies dezelfde al, dan gebeurt er niets. Geeft het id terug.
     */
    async addReminder(taskId, spec) {
      const existing = myReminders(taskId).find((r) => sameReminder(r, spec));
      if (existing) return existing.id;
      const command = reminderCommand(taskId, spec);
      await send([command]);
      return command.args.id;
    },
    deleteReminder: (id) => send([{ type: 'reminder_delete', args: { id } }]),

    // ---- plaatsen (herinneringen op een locatie) ----
    /** Voegt een plaats toe (naam, lat, lon en straal in meters). Geeft het id terug. */
    async addPlace({ name, lat, lon, radius = PLACE_RADIUS_DEFAULT }) {
      const id = makeId();
      await send([{ type: 'place_add', args: { id, name: normalizeText(String(name ?? '')).trim(), lat, lon, radius } }]);
      return id;
    },
    updatePlace: (id, changes) => send([{ type: 'place_update', args: { id, ...(Object.hasOwn(changes, 'name') ? { ...changes, name: normalizeText(String(changes.name ?? '')).trim() } : changes) } }]),
    /** Verwijdert een plaats; de herinneringen op die plaats gaan mee. */
    deletePlace: (id) => send([{ type: 'place_delete', args: { id } }]),
    /** Wijzigt je persoonlijke instellingen, bijvoorbeeld `{ auto_reminder: 10 }` (-1 = geen automatische herinnering). */
    updateSettings: (changes) => send([{ type: 'settings_update', args: { id: settingsId(store.userId), ...changes } }]),
    /** Zet de labels van een taak op basis van namen; onbekende namen worden als label aangemaakt. */
    async setTaskLabels(id, names) {
      const { ids, commands } = labelCommands(names);
      await send([...commands, { type: 'task_update', args: { id, labels: ids } }]);
    },
    /**
     * Verplaatst een taak (met subtaken) naar een project, sectie of bovenliggende taak; optioneel vóór een andere taak
     * (anders achteraan). Is er geen plek tussen twee buren met dezelfde sleutel, dan krijgen de buren erna een nieuwe sleutel
     * in dezelfde reeks (zie core/dnd.js).
     */
    moveTask(id, { project_id, section_id = null, parent_id = null, beforeId = null }) {
      const parent = parent_id ? store.view.tasks.get(parent_id) : null;
      return send(taskMoveCommands(store.view, id, { project_id, section_id: parent ? parent.section_id ?? null : section_id, parent_id, beforeId }));
    },
    completeTask: (id) => send([completeCommand(id)]),
    uncompleteTask: (id) => send([{ type: 'task_uncomplete', args: { id } }]),
    deleteTask: (id) => send([{ type: 'task_delete', args: { id } }]),

    // ---- projecten en secties ----
    async addProject({ name, color, parent_id = null, is_favorite = false, description = '' }) {
      const id = makeId();
      const args = { id, name: name.trim(), order_key: endKey('projects', 'project', { parent_id }) };
      if (description) args.description = description;
      if (color) args.color = color;
      if (parent_id) args.parent_id = parent_id;
      if (is_favorite) args.is_favorite = true;
      await send([{ type: 'project_add', args }]);
      return id;
    },
    updateProject: (id, changes) => send([{ type: 'project_update', args: { id, ...changes } }]),
    /**
     * Zet een project op een andere plek in de zijbalk: onder een ander project (`parent_id`, null = hoogste niveau) en vóór
     * `beforeId` (anders achteraan). Alleen de eigenaar mag een project verplaatsen; de server weigert het anders.
     */
    moveProject: (id, { parent_id = null, beforeId = null }) => send(projectMoveCommands(store.view, id, { parent_id, beforeId })),
    /** Archiveert een project met al zijn subprojecten (de zijbalk laat een subproject van een gearchiveerd project toch niet zien). */
    archiveProject: (id) => send([id, ...projectDescendantIds(store.view, id)].map((x) => ({ type: 'project_update', args: { id: x, is_archived: true } }))),
    /** Zet een gearchiveerd project terug, met de subprojecten die mee zijn gearchiveerd. */
    unarchiveProject: (id) => send([id, ...projectDescendantIds(store.view, id)]
      .filter((x) => store.view.projects.get(x)?.is_archived)
      .map((x) => ({ type: 'project_update', args: { id: x, is_archived: false } }))),
    deleteProject: (id) => send([{ type: 'project_delete', args: { id } }]),
    async addSection(project_id, name) {
      const id = makeId();
      await send([{ type: 'section_add', args: { id, project_id, name: name.trim(), order_key: endKey('sections', 'section', { project_id }) } }]);
      return id;
    },
    updateSection: (id, changes) => send([{ type: 'section_update', args: { id, ...changes } }]),
    deleteSection: (id) => send([{ type: 'section_delete', args: { id } }]),

    // ---- delen en samenwerken ----
    /** Deelt een project met iemand, op gebruikersnaam. De server meldt het als die niet bestaat. */
    /** `role`: 'member' (kan bewerken, de standaard) of 'viewer' (alleen lezen); zie shared/roles.js. */
    shareProject: (project_id, username, role = 'member') => send([{ type: 'project_share', args: { project_id, username: username.trim(), ...(role !== 'member' ? { role } : {}) } }]),
    /** De rol van een lid wijzigen (alleen de eigenaar): 'member' of 'viewer'. Wordt iemand lezer, dan vervallen zijn toewijzingen. */
    updateMemberRole: (project_id, user_id, role) => send([{ type: 'member_update', args: { project_id, user_id, role } }]),
    /** Het eigendom overdragen (alleen de eigenaar): `user_id` wordt eigenaar, jij lid; ook in de subprojecten waar jij eigenaar bent. */
    transferProject: (project_id, user_id) => send([{ type: 'project_transfer', args: { project_id, user_id } }]),
    unshareProject: (project_id, user_id) => send([{ type: 'project_unshare', args: { project_id, user_id } }]),
    leaveProject: (project_id) => send([{ type: 'project_leave', args: { project_id } }]),
    /** Wijst een taak toe aan een lid van het project, of aan niemand (null). */
    assignTask: (id, assignee_id) => send([{ type: 'task_update', args: { id, assignee_id } }]),

    // ---- opmerkingen ----
    /**
     * Zet een opmerking bij een taak (`{ taskId }`) of een project (`{ projectId }`). Wie de schrijver is, vult de server in.
     * Geeft het id terug.
     */
    /** `mentions`: de gebruikers-id's van wie er met @Naam in de tekst wordt genoemd (zie core/mentions.js). */
    async addComment({ taskId = null, projectId = null }, content, mentions = []) {
      const id = makeId();
      const args = { id, content: content.trim() };
      if (taskId) args.task_id = taskId;
      else args.project_id = projectId;
      if (mentions.length > 0) args.mentions = mentions;
      await send([{ type: 'comment_add', args }]);
      return id;
    },
    /** Wijzigt de tekst van een opmerking (en wie erin genoemd wordt). Alleen de schrijver mag dat; de server weigert het anders. */
    updateComment: (id, content, mentions) => send([{ type: 'comment_update', args: { id, content: content.trim(), ...(mentions ? { mentions } : {}) } }]),

    // ---- meldingen bij samenwerken ----
    /** Eén melding gelezen (of weer ongelezen). */
    markNotificationRead: (id, read = true) => send([{ type: 'notification_update', args: { id, is_read: read } }]),
    /** Alle meldingen gelezen, tot en met `upTo` (het tijdstip van de nieuwste die je zag). */
    readAllNotifications: (upTo) => send([{ type: 'notification_read_all', args: upTo ? { up_to: upTo } : {} }]),
    deleteComment: (id) => send([{ type: 'comment_delete', args: { id } }]),

    // ---- bijlagen ----
    /**
     * Maakt van een geüpload bestand een bijlage. `uploaded` is wat de server bij de upload meldde (id, size, sha256, mime). Het
     * uuid volgt uit het id, zodat dit commando niet twee keer wordt uitgevoerd als de app tussen uploaden en bewaren sluit en later
     * opnieuw uploadt (de server geeft dan dezelfde uitkomst).
     */
    /** Een bijlage na de upload: bij een taak (`taskId`), of bij een opmerking op een project (`projectId` met `commentId`). */
    addAttachment: ({ taskId = null, projectId = null, name, uploaded, commentId = null }) => send([{
      type: 'attachment_add', uuid: `attach-${uploaded.id}`.slice(0, 64),
      args: {
        id: uploaded.id, ...(projectId ? { project_id: projectId } : { task_id: taskId }), name: cleanFileName(name), size: uploaded.size, mime: uploaded.mime,
        sha256: uploaded.sha256, ...(commentId ? { comment_id: commentId } : {}),
      },
    }]),
    deleteAttachment: (id) => send([{ type: 'attachment_delete', args: { id } }]),
    /** Een foto of geluid bij een notitie, na de upload (core/attachments.js); het uuid volgt het id, zodat een herhaling niets verdubbelt. */
    addNoteFile: ({ noteId, name, uploaded }) => send([{
      type: 'note_file_add', uuid: `notefile-${uploaded.id}`.slice(0, 64),
      args: { id: uploaded.id, note_id: noteId, name: cleanFileName(name), size: uploaded.size, mime: uploaded.mime, sha256: uploaded.sha256 },
    }]),
    deleteNoteFile: (id) => send([{ type: 'note_file_delete', args: { id } }]),
    /** Een notitie delen met iemand (op gebruikersnaam), als lezer (`viewer`) of bewerker (`editor`); de server maakt de deling. */
    shareNote: (noteId, username, role = 'editor') => send([{ type: 'note_share', args: { note_id: noteId, username, role } }]),
    updateNoteShare: (id, role) => send([{ type: 'note_share_update', args: { id, role } }]),
    /** Een deling weghalen: de eigenaar haalt iemand eraf, of de ander haalt de notitie uit zijn eigen notities. */
    deleteNoteShare: (id) => send([{ type: 'note_share_delete', args: { id } }]),
    /** Een eerdere versie van een notitie terugzetten (de server bewaart eerst de huidige; zie server/noteHistory.ts). */
    restoreNoteRevision: (noteId, revision) => send([{ type: 'note_restore', args: { id: noteId, revision_id: revision.id, title: revision.title, content: revision.content } }]),

    // ---- labels ----
    async addLabel(name) {
      const { ids, commands } = labelCommands([name]);
      await send(commands);
      return ids[0];
    },
    updateLabel: (id, changes) => send([{ type: 'label_update', args: { id, ...changes } }]),
    deleteLabel: (id) => send([{ type: 'label_delete', args: { id } }]),

    // ---- notities (privé, zie SPEC 5k) ----
    /** Maakt een notitie; geeft het id terug. Wat niet is opgegeven, krijgt de standaard. */
    async addNote({ title = '', content = '', background = null, labels = [], is_pinned = false } = {}) {
      const id = makeId();
      const args = { id };
      if (title) args.title = title;
      if (content) args.content = content;
      if (background) args.background = background;
      if (labels.length > 0) args.labels = labels;
      if (is_pinned) args.is_pinned = true;
      await send([{ type: 'note_add', args }]);
      return id;
    },
    updateNote: (id, changes) => send([{ type: 'note_update', args: { id, ...changes } }]),
    /**
     * Notities importeren (core/noteImport.js): eerst de labels die nog niet bestaan (alleen eigen labels), dan de notities, in één
     * reeks commando's. Geeft de nieuwe id's terug in dezelfde volgorde.
     * @param {{ title: string, content: string, background: string | null, labels: string[], is_pinned: boolean, is_archived: boolean }[]} list
     */
    async importNotes(list) {
      const { commands, byName } = labelCommands(list.flatMap((n) => n.labels ?? []), { ownOnly: true });
      const ids = [];
      for (const n of list) {
        const id = makeId();
        ids.push(id);
        const args = { id, title: n.title ?? '', content: n.content ?? '' };
        if (n.background) args.background = n.background;
        const labels = [...new Set((n.labels ?? []).map((name) => byName.get(nameKey(normalizeText(name).trim()))).filter(Boolean))];
        if (labels.length) args.labels = labels;
        if (n.is_pinned) args.is_pinned = true;
        if (n.is_archived) args.is_archived = true;
        commands.push({ type: 'note_add', args });
      }
      await send(commands);
      return ids;
    },
    /** Naar de prullenbak (en niet meer vastgepind); terugzetten kan tot ze na NOTE_TRASH_DAYS dagen wordt opgeruimd. */
    trashNote: (id, now = new Date()) => send([{ type: 'note_update', args: { id, trashed_at: now.toISOString(), is_pinned: false } }]),
    restoreNote: (id) => send([{ type: 'note_update', args: { id, trashed_at: null } }]),
    /** Definitief verwijderen. */
    deleteNotes: (ids) => send(ids.map((id) => ({ type: 'note_delete', args: { id } }))),

    // ---- losse herinneringen (privé, zie SPEC 5r en core/alerts.js) ----
    /**
     * Maakt een herinnering; geeft het id terug. `at` is een zwevend tijdstip ('YYYY-MM-DDTHH:MM'); wat niet is opgegeven, krijgt de
     * standaard (geen herhaling, geen einddatum, geen vooraankondiging, geen labels).
     */
    async addAlert({ title = '', description = '', at, repeat = null, until = null, advance = null, labels = [] }) {
      const id = makeId();
      const args = { id, at };
      if (title) args.title = title;
      if (description) args.description = description;
      if (repeat) args.repeat = repeat;
      if (repeat && until) args.until = until;
      if (advance) args.advance = advance;
      if (labels.length > 0) args.labels = labels;
      await send([{ type: 'alert_add', args }]);
      return id;
    },
    updateAlert: (id, changes) => send([{ type: 'alert_update', args: { id, ...changes } }]),
    /** Klaar: hij gaat niet meer af (ook niet als herhaling), op al je apparaten. Weer aanzetten met reopenAlert. */
    completeAlert: (id, now = new Date()) => send([{ type: 'alert_update', args: { id, done_at: now.toISOString() } }]),
    reopenAlert: (id) => send([{ type: 'alert_update', args: { id, done_at: null } }]),
    /** De eerstvolgende keer overslaan: `skipUntil` uit core/alerts.js (skipNext). */
    skipAlertUntil: (id, skipUntil) => send([{ type: 'alert_update', args: { id, skip_until: skipUntil } }]),
    deleteAlerts: (ids) => send(ids.map((id) => ({ type: 'alert_delete', args: { id } }))),
    /**
     * Hernoemt een label. Labelnamen zijn uniek per eigenaar en niet hoofdlettergevoelig; de server weigert een dubbele naam
     * met DUPLICATE. Hier wordt dat vooraf gecontroleerd: dan komt er een fout terug en wordt er niets verstuurd.
     * @returns {Promise<{ ok: true } | { ok: false, code: 'NOT_FOUND' | 'READONLY' | 'INVALID_ARG' | 'DUPLICATE', message: string }>}
     */
    async renameLabel(id, name) {
      const label = store.view.labels.get(id);
      if (!label) return { ok: false, code: 'NOT_FOUND', message: 'Dit label bestaat niet meer.' };
      if (!isOwnLabel(label, store.userId)) return { ok: false, code: 'READONLY', message: 'Dit label is van iemand anders; je kunt het alleen lezen.' };
      const clean = normalizeText(String(name ?? '')).trim();
      const problem = validateValue(ENTITIES.label.cols.find((c) => c.name === 'name'), clean);
      if (problem) return { ok: false, code: 'INVALID_ARG', message: `Deze naam kan niet: ${problem}.` };
      const key = nameKey(clean);
      for (const other of store.view.labels.values()) {
        if (other.id !== id && isOwnLabel(other, store.userId) && nameKey(other.name) === key) {
          return { ok: false, code: 'DUPLICATE', message: 'Er bestaat al een label met die naam.' };
        }
      }
      if (clean !== label.name) await send([{ type: 'label_update', args: { id, name: clean } }]);
      return { ok: true };
    },

    // ---- sjablonen ----
    // De logica staat in core/templates.js; hier worden het sjabloon en zijn commando's één reeks in de wachtrij.
    /**
     * Bewaart een sjabloon (`kind`: 'project' of 'task'; `content` zoals in shared/template.js). Geeft `{ ok: true, id }`, of
     * `{ ok: false, problem }` als je al het maximum aantal sjablonen hebt.
     */
    async saveTemplate({ kind, name, description = '', color = null, content }) {
      const problem = quotaProblem(store.view, store.userId, { templates: 1 });
      if (problem) return { ok: false, problem };
      const id = makeId();
      const args = { id, kind, name: normalizeText(String(name)).trim(), content };
      if (description.trim()) args.description = normalizeText(description).trim();
      if (color && color !== 'charcoal') args.color = color;
      await send([{ type: 'template_add', args }]);
      return { ok: true, id };
    },
    updateTemplate: (id, changes) => send([{ type: 'template_update', args: { id, ...changes } }]),
    deleteTemplate: (id) => send([{ type: 'template_delete', args: { id } }]),
    /**
     * Maakt een nieuw project uit een sjabloon: één reeks commando's (labels, project, secties, taken, herinneringen) in de wachtrij.
     * Past het niet binnen de grenzen van de server, dan gebeurt er niets en komt `{ ok: false, problem }` terug.
     * `startDate` ('JJJJ-MM-DD' of null = geen datums) is dag 0 van de relatieve datums.
     * @returns {Promise<{ ok: true, id: string, counts: object, undo: () => Promise<void> } | { ok: false, problem: object }>}
     */
    async createProjectFromTemplate(template, { name, startDate = null }) {
      const plan = planTemplate(store.view, template, {
        mode: 'project', projectName: name, startDate, today: todayString(), userId: store.userId, autoReminder: autoReminder(), makeId,
        labels: labelCommands(labelNamesOf(template.content)),
      });
      const problem = quotaProblem(store.view, store.userId, {
        newProject: true, sections: plan.counts.newSections, tasks: plan.counts.tasks, labels: plan.counts.newLabels, reminders: plan.counts.reminders,
      });
      if (problem) return { ok: false, problem };
      await send(plan.commands);
      return { ok: true, id: plan.projectId, counts: plan.counts, undo: () => send([{ type: 'project_delete', args: { id: plan.projectId } }]) };
    },
    /**
     * Zet de taken van een sjabloon in een bestaand project (secties met dezelfde naam worden hergebruikt, de rest nieuw; taken zonder
     * sectie komen in `sectionId`). Zelfde uitkomst als bij createProjectFromTemplate; ongedaan maken haalt de taken en nieuwe secties weg.
     */
    async insertTemplate(template, { projectId, sectionId = null, startDate = null }) {
      const plan = planTemplate(store.view, template, {
        mode: 'insert', projectId, sectionId, startDate, today: todayString(), userId: store.userId, autoReminder: autoReminder(), makeId,
        labels: labelCommands(labelNamesOf(template.content)),
      });
      const problem = quotaProblem(store.view, store.userId, {
        projectId, sections: plan.counts.newSections, tasks: plan.counts.tasks, labels: plan.counts.newLabels, reminders: plan.counts.reminders,
      });
      if (problem) return { ok: false, problem };
      await send(plan.commands);
      const undoCommands = [
        ...plan.newSectionIds.map((id) => ({ type: 'section_delete', args: { id } })),
        ...plan.rootTaskIds.map((id) => ({ type: 'task_delete', args: { id } })),
      ];
      return { ok: true, id: projectId, counts: plan.counts, undo: () => send(undoCommands) };
    },

    // ---- importeren (uit Todoist, of de eigen export) ----
    /**
     * Zet de gekozen projecten uit `readImport` (core/todoistImport.js) in de wachtrij: per project één reeks commando's, eerst
     * gecontroleerd tegen de grenzen van de server (past het niet, dan gebeurt er niets). `onProgress(klaar, totaal)` na elk project.
     * Ongedaan maken verwijdert de geïmporteerde projecten (met "Uit Todoist" alles eronder); nieuwe labels blijven staan.
     * @returns {Promise<{ ok: true, counts: object, rootIds: string[], undo: () => Promise<void> } | { ok: false, problem: object }>}
     */
    async importProjects(projects, { selected, under = null, inboxName = 'Inbox' }, onProgress = () => {}) {
      const plan = planImport(store.view, projects, { selected, under, inboxName, makeId, resolveLabels: labelCommands });
      const problem = importQuotaProblem(store.view, store.userId, plan);
      if (problem) return { ok: false, problem };
      for (const [i, batch] of plan.batches.entries()) {
        await send(batch.commands);
        onProgress(i + 1, plan.batches.length, batch.name);
      }
      return { ok: true, counts: plan.counts, rootIds: plan.rootIds, undo: () => send(plan.rootIds.map((id) => ({ type: 'project_delete', args: { id } }))) };
    },

    // ---- filters ----
    // Een filter wordt bewaard zoals het is getypt, ook als de filtertekst nog niet klopt: de gebruiker kan er later aan
    // verder werken. Of de tekst te lezen is, blijkt pas bij het tonen (compileFilter / evaluateFilter in filter.js).
    async addFilter({ name, query, color }) {
      const id = makeId();
      const args = { id, name: name.trim(), query: query.trim(), order_key: endKey('filters', 'filter', {}) };
      if (color) args.color = color;
      await send([{ type: 'filter_add', args }]);
      return id;
    },
    updateFilter: (id, changes) => send([{
      type: 'filter_update',
      args: { id, ...changes, ...(typeof changes.name === 'string' ? { name: changes.name.trim() } : {}), ...(typeof changes.query === 'string' ? { query: changes.query.trim() } : {}) },
    }]),
    deleteFilter: (id) => send([{ type: 'filter_delete', args: { id } }]),
  };
}
