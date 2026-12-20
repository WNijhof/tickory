// Bouwt de zichtbare onderdelen uit de lokale toestand: de zijbalk, de kop en de takenlijst.
// Geen eigen toestand behalve een bewaarplaats met getekende regels (zie `rowCaches`); elke wijziging in de opslag tekent het
// scherm opnieuw, en een regel waarvan de gegevens niet veranderden wordt hergebruikt in plaats van opnieuw gebouwd.
//
// AANHAKEN VOOR LATERE ONDERDELEN (zoeken, filters, labels): de zijbalk heeft twee lege plekken met een vaste id, `#sidebar-search`
// (bovenaan, onder de knop "Taak toevoegen", voor een zoekveld of zoekknop) en `#sidebar-extra` (direct onder Binnenkort en vóór
// Favorieten, voor Filters en Labels). `sidebar()` maakt de plekken bij elke keer tekenen opnieuw leeg aan; een onderdeel dat er iets
// in zet, meldt zich één keer aan met `sidebarHooks.push(({ search, extra }) => { … })`. app.js roept elke aangemelde functie aan
// direct nadat de zijbalk is getekend, met de twee plekken als argument. In de kop van de pagina is `#topbar-tools` (index.html)
// de plek voor een zoekveld in het midden; die is vast en wordt niet opnieuw getekend.
//
// WEERGAVEN (bord en kalender): `mainView` kiest bij een project op `project.view_style` ('list' | 'board' | 'calendar', zie
// core/projectViews.js) en bij Binnenkort op een voorkeur van dit apparaat. Het bord staat in ui/board.js en de kalender in
// ui/calendar.js; beide krijgen hun gegevens en handelingen mee en hebben zelf geen toestand in de opslag. Een kaart op het bord is
// dezelfde regel als in de lijst (`buildRow`, met de variant 'card'), zodat afvinken en openen via `bindList` hetzelfde werken.

import { isInboxId } from '../../shared/schema.js';
import {
  archivedList, attachmentCounts, commentCounts, counts, favoriteProjects, foldRows, isArchivedProject, isShared, membersOf, navProjects, projectCommentCount, projectView,
  mySettings, roleIn, subtaskCounts, subtasksOf, tasksWithReminder, todayView, upcomingDays,
} from '../core/selectors.js';
import { comparator, groupRows, sortTasks } from '../core/listOptions.js';
import { isDefaultOptions, optionsFor, viewKey } from '../../shared/viewOptions.js';
import { applyDayOrder } from '../../shared/dayOrder.js';
import { addDays, daysBetween, formatDayHeading } from '../core/format.js';
import { periodTitle, startOfCalendarWeek } from '../core/calendar.js';
import { colorClass } from '../core/colors.js';
import { rowModel } from '../core/rowModel.js';
import { getLocale, t } from '../core/i18n.js';
import { VIEW_STYLES, boardColumns, viewStyleOf } from '../core/projectViews.js';
import { passesPrio } from '../../shared/viewOptions.js';
import { h } from './dom.js';
import { renderInline, renderMarkdown } from './markdown.js';
import { emptyArt, icon } from './icons.js';
import { boardView } from './board.js';
import { calendarView } from './calendar.js';
import { upcomingStyle, viewSwitch } from './viewSwitch.js';
import { canEditProject } from '../core/access.js';
import { withFrom } from '../core/backRoute.js';

/** Afvinken: zo lang duren het vinkje en het vervagen (.task-completing in app.css), en daarna het dichtklappen van de regel (leaveRow). */
const COMPLETE_MS = 100;
const LEAVE_MS = 100;

const sameRoute = (a, b) => a.type === b.type && (a.id ?? null) === (b.id ?? null);

/** Functies die na elke keer tekenen van de zijbalk de plekken `{ search, extra }` mogen vullen (zie bovenaan). */
export const sidebarHooks = [];

/**
 * Eigen schermen voor een soort route (`route.type`): `viewHooks.filter = (ctx) => ({ title, count, lead, actions, nodes })`.
 * `ctx` heeft view, route, today, now, me, userName, handlers en de hulpmiddelen `rows(lijst, toonProject)`, `group` en `emptyState`.
 */
export const viewHooks = {};

/** Het gekleurde bolletje van een project of label. */
export const dot = (color, extra = '') => h('span', { class: `dot ${colorClass(color)}${extra ? ` ${extra}` : ''}`, 'aria-hidden': 'true' });

// ---------- zijbalk ----------

export function sidebar({ view, today, route, handlers, me = null }) {
  const n = counts(view, today);
  const countOf = (count) => count > 0 && h('span', { class: 'nav-count' }, String(count));
  const item = ({ target, label, lead, count = 0, shared = false, readOnly = false, fk, list = null }) => {
    const active = sameRoute(route, target);
    // `list` (inbox, favorite of tree) maakt van een project een plek om op te slepen en iets om te slepen (ui/dragdrop.js)
    return h('button', {
      class: `nav-item${active ? ' active' : ''}`, type: 'button', 'aria-current': active ? 'page' : null, dataset: { fk, ...(list ? { projectId: target.id, list } : {}) },
      // Ctrl+klik (Cmd op een Mac): naast elkaar openen, in de rechter kolom (core/split.js)
      onclick: (e) => ((e.ctrlKey || e.metaKey) && handlers.openBeside ? handlers.openBeside(target) : handlers.navigate(target)),
    },
    lead,
    h('span', { class: 'nav-label' }, label),
    readOnly
      ? h('span', { class: 'nav-shared nav-readonly', title: t('role.viewerBadge'), role: 'img', 'aria-label': t('role.viewerBadge') }, icon('eye'))
      : shared && h('span', { class: 'nav-shared', title: t('nav.sharedProject'), role: 'img', 'aria-label': t('nav.sharedProjectLabel') }, icon('users')),
    countOf(count));
  };
  const projectItem = (project, extra = {}) => item({
    target: { type: 'project', id: project.id }, label: project.name, lead: dot(project.color), count: n.perProject.get(project.id) ?? 0,
    shared: isShared(view, project.id), readOnly: !canEditProject(view, project.id, me?.id), ...extra,
  });
  const inbox = view.projects.get(me?.inbox_project_id) ?? [...view.projects.values()].find((p) => isInboxId(p.id));
  const favorites = favoriteProjects(view);
  const archivedCount = archivedList(view).length;

  return [
    h('div', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, icon('check')), h('span', { class: 'brand-name' }, 'Tickory')),
    h('button', { class: 'sidebar-add', type: 'button', 'aria-keyshortcuts': 'q', onclick: () => handlers.quickAdd() }, h('span', { class: 'sidebar-add-plus', 'aria-hidden': 'true' }, icon('plus')), t('quick.addTask')),
    h('div', { id: 'sidebar-search', class: 'sidebar-slot' }),
    h('nav', { class: 'nav', 'aria-label': t('nav.views') },
      inbox && item({ target: { type: 'project', id: inbox.id }, label: inbox.name, lead: icon('inbox'), count: n.perProject.get(inbox.id) ?? 0, fk: 'nav-inbox', list: 'inbox' }),
      item({ target: { type: 'today' }, label: t('nav.today'), lead: icon('today'), count: n.today, fk: 'nav-today' }),
      item({ target: { type: 'upcoming' }, label: t('nav.upcoming'), lead: icon('upcoming'), fk: 'nav-upcoming' }),
      h('div', { id: 'sidebar-extra', class: 'sidebar-slot' }),
      favorites.length > 0 && [
        h('div', { class: 'nav-heading' }, h('span', {}, t('nav.favorites'))),
        favorites.map((p) => projectItem(p, { fk: `fav:${p.id}`, list: 'favorite' })),
      ],
      h('div', { class: 'nav-heading', dataset: { dropTop: '1' } },
        h('span', {}, t('nav.projects')),
        h('div', { class: 'nav-heading-buttons' },
          h('button', { class: 'icon-button', type: 'button', 'aria-label': t('nav.addProject'), title: t('nav.addProject'), onclick: () => handlers.addProject() }, icon('plus')),
          h('button', { class: 'icon-button', type: 'button', 'aria-label': t('template.menu.fromTemplate'), title: t('template.menu.fromTemplate'), dataset: { fk: 'nav-from-template' }, onclick: () => handlers.projectFromTemplate() }, icon('template')))),
      navProjects(view).map(({ project, depth, hasChildren, collapsed }) => h('div', { class: 'nav-row', dataset: { depth: String(Math.min(depth, 3)), hasChildren: String(hasChildren && !collapsed) } },
        hasChildren // inklappen is persoonlijk (ook voor een lezer): op de server een eigen voorkeur, zie server/projectPrefs.ts
          ? h('button', {
            class: 'nav-toggle', type: 'button', 'aria-expanded': String(!collapsed), dataset: { fk: `toggle:${project.id}` },
            'aria-label': collapsed ? t('nav.expand', { name: project.name }) : t('nav.collapse', { name: project.name }),
            onclick: () => handlers.toggleProject(project),
          }, icon(collapsed ? 'chevronRight' : 'chevronDown'))
          : h('span', { class: 'nav-toggle nav-toggle-empty', 'aria-hidden': 'true' }),
        projectItem(project, { fk: `project:${project.id}`, list: 'tree' }))),
      archivedCount > 0 && h('button', { class: 'nav-link', type: 'button', onclick: handlers.showArchive }, icon('archive'), t('nav.archived')),
    ),
    h('div', { class: 'sidebar-footer' },
      h('button', { class: 'nav-item', type: 'button', onclick: handlers.settings },
        h('span', { class: 'nav-avatar', 'aria-hidden': 'true' }, me ? initialsOf(me.name) : icon('settings')),
        h('span', { class: 'nav-stack' },
          h('span', { class: 'nav-label' }, me ? me.name : t('settings.title')),
          me && h('span', { class: 'nav-count' }, t('settings.title')))),
      h('button', { class: 'icon-button', type: 'button', 'aria-label': t('shortcuts.open'), title: t('shortcuts.open'), 'aria-keyshortcuts': '?', onclick: handlers.shortcuts }, icon('keyboard'))),
  ];
}

const initialsOf = (name) => [...String(name ?? '?').trim()][0]?.toLocaleUpperCase() ?? '?';

// ---------- takenlijst ----------

/**
 * Getekende regels, per taak-id: { json (de gegevens waarmee ze getekend is), node, task (de nieuwste taak, voor de knoppen), model }.
 * De regels zelf hebben geen eigen gebeurtenissen: `bindList` luistert één keer op de hele lijst (zie hieronder). Dat scheelt bij
 * duizenden taken veel tijd bij het tekenen. Per kolom ('main', en 'side' als er twee lijsten naast elkaar staan): dezelfde taak kan
 * links en rechts in beeld zijn, en een element kan maar op één plek staan.
 */
const rowCaches = { main: new Map(), side: new Map() };
const cacheOf = (pane) => rowCaches[pane === 'side' ? 'side' : 'main'];

/** Een element maken zonder omwegen (voor de regels, waar het om snelheid gaat). */
function mk(tag, cls, ...kids) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  for (const kid of kids) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

/** Een knop in een regel; `act` zegt `bindList` wat er bij een klik moet gebeuren. */
function rowButton(cls, act, ...kids) {
  const el = mk('button', cls, ...kids);
  el.type = 'button';
  el.dataset.act = act;
  return el;
}

/** Maakt de regel van één taak uit zijn gegevens (zie core/rowModel.js). */
function buildRow(m, variant = '') {
  const card = variant === 'card';
  const li = mk('li', `task prio-${m.priority}${m.done ? ' task-done' : ''}${m.depth > 0 ? ' task-sub' : ''}${card ? ' task-card' : ''}`);
  li.dataset.id = m.id;
  li.dataset.depth = String(m.depth);
  if (card) li.dataset.taskId = m.id; // aanhaakpunt voor slepen: zie de lijst bovenaan ui/board.js
  if (m.readOnly) {
    li.classList.add('task-readonly'); // een project dat je alleen leest (core/access.js): niet afvinken, slepen of snel wijzigen
    li.dataset.readonly = 'true';
  }

  // het vakje om te selecteren (ui/selection.js); alleen zichtbaar tijdens het selecteren, zie bulk.css
  const selBox = rowButton('sel-box', 'select');
  selBox.setAttribute('role', 'checkbox');
  selBox.setAttribute('aria-checked', 'false');
  selBox.setAttribute('aria-label', t('bulk.rowLabel', { name: m.title ?? m.content }));
  selBox.dataset.fk = `sel:${m.id}`;

  const check = rowButton('check', 'check');
  check.dataset.fk = `check:${m.id}`;
  check.setAttribute('aria-pressed', String(m.done));
  check.setAttribute('aria-label', m.done ? t('task.reopenLabel', { name: m.title ?? m.content }) : t('task.completeLabel', { name: m.title ?? m.content }));
  if (m.readOnly) {
    check.setAttribute('aria-disabled', 'true');
    check.setAttribute('aria-label', t('readonly.checkLabel', { name: m.title ?? m.content }));
    check.title = t('readonly.cannotComplete');
  }

  const chips = [];
  const chip = (cls, ...kids) => mk('span', `chip ${cls}`, ...kids);
  if (m.due) {
    // een tik op de datum opent de snelle datum- en tijdkiezer (handlers.reschedule); alleen waar je de taak mag wijzigen
    if (!m.readOnly && !m.done) {
      const due = rowButton(`chip chip-due chip-due-edit due-${m.due.status}`, 'date', icon('calendar'), m.due.text);
      due.dataset.fk = `due:${m.id}`;
      due.title = t('task.dueEditTitle');
      chips.push(due);
    } else chips.push(chip(`chip-due due-${m.due.status}`, icon('calendar'), m.due.text)); // bij een herhaling staat ↻ al in de tekst
  }
  if (m.duration) chips.push(chip('chip-duration', icon('clock'), m.duration.text));
  if (m.deadline) chips.push(chip(`chip-deadline${m.deadline.overdue ? ' due-overdue' : ''}`, m.deadline.text));
  if (m.subtasks) {
    const body = [icon('subtasks'), m.subtasks.text];
    if ((m.hasChildren || m.collapsed) && (!m.readOnly || m.peek)) {
      const toggle = rowButton('chip chip-subtasks chip-toggle', m.peek ? 'peek' : 'fold', ...body, icon(m.collapsed ? 'chevronRight' : 'chevronDown'));
      toggle.dataset.fk = `fold:${m.id}`;
      toggle.setAttribute('aria-expanded', String(!m.collapsed));
      toggle.setAttribute('aria-label', m.subtasks.label);
      toggle.title = m.subtasks.label;
      chips.push(toggle);
    } else {
      const plain = chip('chip-subtasks', ...body);
      plain.title = m.subtasks.label;
      chips.push(plain);
    }
  }
  if (m.comments) {
    const c = chip('chip-comments', icon('comment'), String(m.comments.count));
    c.title = m.comments.label;
    chips.push(c);
  }
  if (m.attachments) {
    const c = chip('chip-attachments', icon('paperclip'), String(m.attachments.count));
    c.title = m.attachments.label;
    chips.push(c);
  }
  for (const label of m.labels) {
    // een knop: het label openen toont alle taken met dat label
    const open = rowButton(`chip chip-label ${colorClass(label.color)}`, 'label', `@${label.name}`);
    open.dataset.label = label.id;
    open.title = t('label.openLabel', { name: label.name });
    chips.push(open);
  }
  if (m.bell) {
    const bell = chip('chip-bell', '🔔');
    bell.title = t('reminder.bell');
    bell.setAttribute('role', 'img');
    bell.setAttribute('aria-label', t('reminder.bell'));
    chips.push(bell);
  }
  if (m.completedAt) chips.push(chip('chip-completed', icon('check'), m.completedAt));
  if (m.assignee) {
    const who = chip(`chip-assignee${m.assignee.mine ? ' chip-mine' : ''}`, m.assignee.text);
    who.title = m.assignee.title;
    who.dataset.initials = m.assignee.initials;
    chips.push(who);
  }

  const body = rowButton('task-body', 'open', mk('span', 'task-title', ...renderInline(m.content)), m.description ? mk('span', 'task-desc', m.description) : null);
  body.dataset.fk = `open:${m.id}`; // zodat de toetsenbordfocus terugkomt na verplaatsen (ui/dragdrop.js)
  li.append(...(m.readOnly ? [] : [selBox]), check, mk('div', 'task-content', body, chips.length > 0 ? mk('div', 'task-meta', ...chips) : null)); // een taak die je alleen leest, kies je niet
  if (!m.readOnly) li.append(mk('span', 'drag-handle')); // handvat om te slepen; zichtbaar in lijsten waar dat kan (dnd.css), zie ui/dragdrop.js
  if (m.project) li.append(mk('span', 'chip chip-project', dot(m.project.color), mk('span', 'chip-project-name', m.project.name)));
  if (variant === 'completed' && !m.readOnly) {
    // in het overzicht Voltooid: een duidelijke knop om de taak terug te zetten (ui/completed.js)
    const back = rowButton('completed-restore', 'restore', t('completed.restore'));
    back.dataset.fk = `restore:${m.id}`;
    back.setAttribute('aria-label', t('completed.restoreLabel', { name: m.title ?? m.content }));
    li.append(back);
  }
  if (card && !m.readOnly) {
    // Op een telefoon verdwijnen de snelle knoppen (er is geen aanwijzer); dit menu blijft dus altijd zichtbaar.
    const move = rowButton('icon-button card-move', 'move', icon('move'));
    move.dataset.fk = `move:${m.id}`;
    move.setAttribute('aria-label', t('board.moveLabel', { name: m.title ?? m.content }));
    move.title = t('board.move');
    li.append(move);
  }
  return li;
}

/** De snelle knoppen (bewerken, dag kiezen, opmerking, ⋯ meer) van een regel; ze worden pas gemaakt als je de regel aanwijst of er met het toetsenbord in komt. */
function ensureActions(li, model) {
  if (model.readOnly || li.querySelector('.task-actions')) return; // een lezer heeft niets om snel te wijzigen
  const make = (act, iconName, label, title) => {
    const b = rowButton('icon-button', act, icon(iconName));
    b.setAttribute('aria-label', label);
    b.title = title;
    return b;
  };
  li.append(mk('span', 'task-actions',
    make('edit', 'pencil', t('task.actionEdit', { name: model.content }), t('task.edit')),
    make('date', 'calendar', t('task.actionDate', { name: model.content }), t('task.actionDateTitle')),
    // zoals Todoist: een opmerking, en ⋯ voor de rest (verwijderen staat in dat menu, ui/taskMenu.js)
    make('comment', 'comment', t('task.actionComment', { name: model.content }), t('task.actionCommentTitle')),
    make('more', 'more', t('task.actionMore', { name: model.content }), t('task.actionMoreTitle'))));
}

// ---------- een afgevinkte regel rustig laten verdwijnen ----------
//
// Na afvinken verdwijnt de regel uit de lijst. Zonder meer schieten de regels eronder dan in één keer omhoog; en staat je lijst
// onderaan (de laatste boodschappen), dan wordt de pagina korter en schuift de browser juist alles erboven omlaag. Daarom klapt de
// regel eerst dicht (leaveRow) en houdt de lijst zolang haar hoogte vast (holdHeight): de regels eronder schuiven altijd rustig
// omhoog en wat erboven staat, blijft staan. Die hoogte laat los zodra dat kan zonder verspringen (je scrolt weer omhoog, zodat het
// einde van de lijst onder de rand van het scherm valt) en bij een ander scherm in die kolom (paneShown, vanuit app.js).

const reducedMotion = () => Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
/** De lijsten (#content, #side-content) waarvan de hoogte nu vastgehouden wordt. */
const heldBoxes = new Set();
/** Per lijst het scherm dat er het laatst in getekend is (zie paneShown). */
const shownIn = new WeakMap();
let watchingScroll = false;

function releaseHeight(box) {
  box.style.minHeight = '';
  heldBoxes.delete(box);
}

/** Loslaten waar dat kan: het einde van de lijst zelf (zonder de vastgehouden ruimte) valt onder de rand van het scherm of de kolom. */
function releaseWhereHarmless() {
  for (const box of heldBoxes) {
    if (!box.isConnected) { releaseHeight(box); continue; }
    const end = box.lastElementChild?.getBoundingClientRect().bottom ?? box.getBoundingClientRect().top;
    const pane = box.closest('#main-pane, #side-pane');
    const visibleBottom = Math.min(globalThis.innerHeight, pane ? pane.getBoundingClientRect().bottom : Infinity);
    if (end >= visibleBottom) releaseHeight(box);
  }
}

/** Houd de hoogte van de lijst van `el` vast (CSSOM, geen style-attribuut: de Content-Security-Policy staat dat niet toe). */
export function holdHeight(el) {
  const box = el.closest?.('#content, #side-content');
  if (!box) return;
  const height = Math.ceil(box.getBoundingClientRect().height);
  if (!(parseFloat(box.style.minHeight) >= height)) box.style.minHeight = `${height}px`;
  heldBoxes.add(box);
  if (!watchingScroll) {
    watchingScroll = true;
    // scroll bubbelt niet; met capture komt ook het scrollen van een kolom (naast elkaar) hier langs
    document.addEventListener('scroll', () => { if (heldBoxes.size > 0) releaseWhereHarmless(); }, { capture: true, passive: true });
  }
}

/** Na het tekenen van een kolom (app.js): staat er een ander scherm in dan de vorige keer, dan mag de lijst weer haar eigen hoogte hebben. */
export function paneShown(box, routeKey) {
  if (shownIn.get(box) === routeKey) return;
  shownIn.set(box, routeKey);
  if (heldBoxes.has(box)) releaseHeight(box);
}

/**
 * Klap een regel dicht (vervaagt verder, hoogte naar 0), zodat de regels eronder rustig omhoog schuiven; daarna haalt het afvinken
 * hem echt weg. De regel blijft dichtgeklapt staan tot het scherm opnieuw getekend is. Zonder animatie (minder beweging): meteen klaar.
 */
export function leaveRow(li) {
  holdHeight(li);
  if (reducedMotion() || !li.isConnected || typeof li.animate !== 'function') return Promise.resolve();
  const height = li.getBoundingClientRect().height;
  li.classList.add('task-leaving');
  const anim = li.animate([
    { height: `${height}px`, opacity: 0.35 },
    { height: '0px', opacity: 0, paddingTop: '0px', paddingBottom: '0px', borderBottomWidth: '0px' },
  ], { duration: LEAVE_MS, easing: 'ease-in', fill: 'forwards' });
  return anim.finished.then(() => {}, () => {});
}

/**
 * Koppelt het gedrag van de takenlijst (afvinken, openen, in- en uitklappen, snelle knoppen) aan de vaste houder van de lijst.
 * Eén keer aanroepen; werkt voor alle regels, ook de latere.
 * @param {HTMLElement} container
 */
export function bindList(container, handlers, pane = 'main') {
  const rowCache = { get: (id) => cacheOf(pane).get(id) };
  const rowOf = (target) => {
    const li = target.closest?.('li.task');
    const entry = li ? rowCache.get(li.dataset.id) : null;
    return entry ? { li, entry } : null;
  };
  container.addEventListener('click', (e) => {
    // een link in de titel van een taak opent zichzelf (nieuw tabblad of de browser van de telefoon); de taak gaat dan niet open
    if (e.target.closest?.('.task-title a[href]')) return;
    const hit = rowOf(e.target);
    if (!hit) return;
    const { li, entry } = hit;
    const control = e.target.closest('[data-act]');
    const act = control?.dataset.act;
    const task = entry.task;
    if (entry.model.readOnly && act && act !== 'open' && act !== 'label') {
      // alleen lezen: afvinken en snel wijzigen kan niet; zeg dat, in plaats van niets te doen
      if (act === 'check') handlers.readOnlyNotice?.(task);
      return;
    }
    if (act === 'check') {
      if (entry.model.done || li.classList.contains('task-completing')) {
        handlers.toggle(task);
        return;
      }
      // een korte animatie voordat de taak uit de lijst verdwijnt (niet bij "minder beweging"): vervagen, dan dichtklappen (leaveRow)
      if (reducedMotion()) {
        holdHeight(li);
        handlers.toggle(task);
        return;
      }
      li.classList.add('task-completing');
      control.setAttribute('aria-pressed', 'true');
      holdHeight(li);
      setTimeout(async () => {
        const now = rowCache.get(li.dataset.id)?.task ?? task;
        // niet dichtklappen wat blijft staan: een terugkerende taak (met de volgende datum), of elke taak als de lijst afgevinkte taken toont
        if (!now.due?.recurrence && !handlers.keepsDone?.(pane)) await leaveRow(li);
        handlers.toggle(now);
      }, COMPLETE_MS);
      return;
    }
    if (act === 'restore') handlers.restoreTask?.(task);
    else if (act === 'label') handlers.openLabel?.(control.dataset.label);
    else if (act === 'fold') handlers.toggleTask(task);
    else if (act === 'peek') {
      // alleen hier uitklappen (niet bewaard bij de taak): onthouden in deze sessie, en opnieuw tekenen
      if (!peeked.delete(task.id)) peeked.add(task.id);
      handlers.refresh();
    }
    else if (act === 'move') handlers.moveCard(task);
    else if (act === 'date') handlers.reschedule(task);
    else if (act === 'delete') handlers.removeTask(task);
    else if (act === 'comment') handlers.openComments?.(task);
    else if (act === 'more') handlers.taskMenu?.(task, control.getBoundingClientRect(), entry.model);
    else if (act || !e.target.closest('button, a')) handlers.open(task); // "open", "edit", of een klik op de regel zelf
  });
  const reveal = (e) => {
    const hit = rowOf(e.target);
    if (hit) ensureActions(hit.li, hit.entry.model);
  };
  container.addEventListener('mouseover', reveal);
  container.addEventListener('focusin', reveal);
  // de rechtermuisknop (of de menutoets) op een taak: het menu van de taak, zoals Todoist (ui/taskMenu.js); op een link het menu van de browser
  container.addEventListener('contextmenu', (e) => {
    const hit = rowOf(e.target);
    if (!hit || !handlers.taskMenu || e.target.closest?.('a[href]')) return;
    e.preventDefault();
    const r = hit.li.getBoundingClientRect();
    const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left + 40, y: r.top + r.height / 2 };
    handlers.taskMenu(hit.entry.task, at, hit.entry.model);
  });
}

/** De beschrijving van een project met opmaak (Markdown), onder de titel; niets als er geen is. */
function projectDescription(project) {
  const text = String(project.description ?? '').trim();
  return text ? h('div', { class: 'project-desc', 'aria-label': t('project.descriptionLabel'), role: 'note', dataset: { fk: 'project-desc' } }, renderMarkdown(text)) : null;
}

/** Taken waarvan de subtaken in een overzicht zijn uitgeklapt (alleen in deze sessie; zie `withSubtasks`). */
const peeked = new Set();

/**
 * Voor een overzicht (Vandaag, Aankomend, een label of filter): een taak met open subtaken krijgt een pijltje, en uitgeklapt staan
 * die subtaken eronder (een niveau dieper, tot drie diep). Een subtaak die zelf al in de lijst staat, komt er niet nog eens bij.
 */
export function withSubtasks(list, view, open = peeked) {
  const present = new Set(list.map((r) => r.task.id));
  const out = [];
  const add = (task, depth) => {
    const kids = subtasksOf(view, task.id).filter((k) => !k.checked && !present.has(k.id));
    const isOpen = kids.length > 0 && open.has(task.id);
    out.push({ task, depth, hasChildren: kids.length > 0, collapsed: kids.length > 0 && !isOpen, peek: kids.length > 0 });
    if (isOpen && depth < 3) for (const k of kids) add(k, depth + 1);
  };
  for (const r of list) {
    if (r.depth) out.push(r);
    else add(r.task, 0);
  }
  return out;
}

/** Zet getekende regels in een lijst en bewaart ze voor de volgende keer. `pool` verzamelt wat nu in gebruik is. */
function rowsOf(list, pool, ctx) {
  return list.map(({ task, depth = 0, hasChildren = false, collapsed = false, peek = false }) => {
    const model = rowModel(task, { ...ctx, depth, hasChildren, collapsed, peek, reminder: ctx.reminders.has(task.id), showCompletedAt: ctx.variant === 'completed', readOnly: !canEditProject(ctx.view, task.project_id, ctx.me?.id) });
    const json = ctx.variant ? `${ctx.variant}|${JSON.stringify(model)}` : JSON.stringify(model);
    if (pool.has(task.id)) return buildRow(model, ctx.variant); // dezelfde taak staat al in beeld (twee lijsten van een filter): een eigen regel
    let entry = cacheOf(ctx.pane).get(task.id);
    if (entry && entry.json === json) {
      entry.task = task;
    } else {
      entry = { json, task, model, node: buildRow(model, ctx.variant) };
    }
    pool.set(task.id, entry);
    return entry.node;
  });
}

/** Vergeet alle getekende regels. */
export function resetRowCache() {
  rowCaches.main = new Map();
  rowCaches.side = new Map();
}

// ---------- groepen, lege staat en kop ----------

const count = (n) => h('span', { class: 'group-count' }, String(n));

export function group({ title, rows, total, collapsible = null, extra = null, footer = null, drop = null, dayOrder = null, moveSection = null, description = '' }) {
  const head = title && h('div', { class: 'group-head' },
    collapsible && h('button', {
      class: 'group-toggle', type: 'button', 'aria-expanded': String(!collapsible.collapsed), dataset: { fk: collapsible.fk },
      'aria-label': collapsible.collapsed ? t('section.expand', { name: title }) : t('section.collapse', { name: title }), onclick: collapsible.toggle,
    }, icon(collapsible.collapsed ? 'chevronRight' : 'chevronDown')),
    h('h2', { class: 'group-title' }, title),
    total > 0 && count(total),
    extra);
  const collapsed = collapsible?.collapsed;
  // `drop`: hier kunnen taken heen gesleept worden (project en sectie); `dayOrder`: een groep van Vandaag die je zelf op volgorde zet
  // ('overdue' of 'today'); `moveSection`: de sectie zelf is aan haar kop te verslepen (het id). Zie ui/dragdrop.js.
  const dataset = { ...(drop ? { dropProject: drop.projectId, dropSection: drop.sectionId ?? '' } : dayOrder ? { dayOrder } : {}), ...(moveSection ? { moveSection } : {}) };
  return h('section', { class: `group${collapsed ? ' group-collapsed' : ''}`, dataset },
    head,
    // de beschrijving van een sectie, met opmaak (Markdown), onder de kop; ingeklapt niet
    !collapsed && String(description ?? '').trim() && h('div', { class: 'section-desc', role: 'note', 'aria-label': t('section.descriptionLabel', { name: title }) }, renderMarkdown(String(description).trim())),
    !collapsed && rows.length > 0 && h('ul', { class: 'tasks' }, rows),
    !collapsed && footer);
}

export function emptyState({ title, text, action = null }) {
  return h('div', { class: 'empty' }, emptyArt(), h('p', { class: 'empty-title' }, title), text && h('p', { class: 'empty-text' }, text), action);
}

/** "Gedeeld met Anna en Bob", of niets als het project van jou alleen is. */
function sharedWith(view, projectId, me, userName) {
  const others = membersOf(view, projectId).filter((m) => m.user_id !== me?.id).map((m) => userName(m.user_id) ?? t('common.someone'));
  if (others.length === 0) return null;
  const names = others.length === 1 ? others[0] : t('common.listAnd', { first: others.slice(0, -1).join(', '), last: others[others.length - 1] });
  const mine = roleIn(view, projectId, me?.id);
  return h('p', { class: 'hint shared-with' }, t('share.sharedWith', { names }), mine === 'owner' ? '' : ` · ${mine === 'viewer' ? t('share.youAreViewer') : t('share.youAreMember')}`);
}

const addInline = (handlers, target, label = t('quick.addTask')) =>
  h('button', { class: 'add-inline', type: 'button', onclick: () => handlers.quickAdd(target) }, icon('plus'), label);

// ---------- Aankomend: de strook met de week (zoals Todoist) ----------

/** Zoveel dagen staan er in Aankomend, en zoveel komen erbij met "Meer dagen tonen". */
const UPCOMING_STEP = 28;
/** Aankomend in deze sessie: hoeveel dagen (`span`) en welke week de strook toont (`week`, de eerste dag; null = deze week). */
const upcomingState = { span: UPCOMING_STEP, week: null };

/** Spring in de kolom van `from` naar de dag `date` (de kop van die dag komt bovenaan, onder de vaste kop). */
function scrollToDay(from, date) {
  const pane = from?.closest?.('#main-pane, #side-pane') ?? document;
  const el = pane.querySelector(`.upcoming-day[data-day="${date}"]`);
  if (el) el.scrollIntoView({ block: 'start', behavior: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/**
 * De strook bovenaan Aankomend: de maand, vorige/volgende week en Vandaag, en de zeven dagen van de week (een stip bij dagen met taken).
 * Een dag aanklikken springt naar die dag in de lijst; ligt hij verder dan de lijst, dan komen er eerst dagen bij.
 */
function upcomingStrip({ today, week, busy, lastShown, handlers }) {
  const thisWeek = startOfCalendarWeek(today);
  const weekdayOf = (day) => new Intl.DateTimeFormat(getLocale(), { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`)).replace('.', '');
  const go = (date, el) => {
    const pane = el.closest('#main-pane, #side-pane');
    if (date > lastShown) {
      upcomingState.span = daysBetween(today, date) + 8;
      handlers.refresh();
    }
    scrollToDay(pane ?? el, date);
  };
  const shift = (n, el) => {
    const pane = el.closest('#main-pane, #side-pane');
    const next = addDays(week, 7 * n);
    upcomingState.week = next < thisWeek ? thisWeek : next;
    handlers.refresh();
    const first = upcomingState.week < today ? today : upcomingState.week;
    scrollToDay(pane, first);
  };
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  return h('div', { class: 'upcoming-strip', dataset: { fk: 'upcoming-strip' } },
    h('div', { class: 'upcoming-strip-head' },
      h('strong', { class: 'upcoming-month' }, periodTitle('month', days.find((d) => d >= today) ?? week, getLocale())),
      h('div', { class: 'upcoming-nav' },
        h('button', { class: 'icon-button', type: 'button', 'aria-label': t('upcoming.prevWeek'), title: t('upcoming.prevWeek'), disabled: week <= thisWeek, dataset: { fk: 'upcoming-prev' }, onclick: (e) => shift(-1, e.currentTarget) }, icon('chevronLeft')),
        h('button', { class: 'icon-button', type: 'button', 'aria-label': t('upcoming.nextWeek'), title: t('upcoming.nextWeek'), dataset: { fk: 'upcoming-next' }, onclick: (e) => shift(1, e.currentTarget) }, icon('chevronRight')),
        h('button', { class: 'button button-small', type: 'button', dataset: { fk: 'upcoming-today' }, onclick: (e) => { upcomingState.week = null; handlers.refresh(); scrollToDay(e.currentTarget.isConnected ? e.currentTarget : document.querySelector('.upcoming-strip'), today); } }, t('nav.today')))),
    h('div', { class: 'upcoming-days', role: 'group', 'aria-label': t('upcoming.weekLabel') }, days.map((day) => h('button', {
      type: 'button', class: `upcoming-daybtn${day === today ? ' is-today' : ''}${busy.has(day) ? ' has-tasks' : ''}`, disabled: day < today,
      'aria-label': formatDayHeading(day, today), dataset: { fk: `upcoming-day:${day}` }, onclick: (e) => go(day, e.currentTarget),
    }, h('span', { class: 'upcoming-wd' }, weekdayOf(day)), h('span', { class: 'upcoming-dn' }, String(Number(day.slice(8)))), h('span', { class: 'upcoming-dot', 'aria-hidden': 'true' })))));
}

/** De knop "Sorteren" bovenaan een lijst: opent de keuze voor sorteren en groeperen; ze is gemarkeerd zolang er een eigen keuze geldt. */
const onPhone = () => Boolean(globalThis.matchMedia?.('(max-width: 760px)').matches);
const optionsButton = (handlers, route, options) => h('button', {
  class: `button button-small button-ghost btn-options${options.sort === 'manual' && options.group === 'default' ? '' : ' active'}`, type: 'button',
  'aria-haspopup': 'dialog', dataset: { fk: 'list-options' }, onclick: () => handlers.viewOptions(route),
}, icon('sliders'), h('span', { class: 'btn-label' }, t('listopt.button')));

/**
 * De knop "Voltooid" bovenaan een lijst: naar het overzicht Voltooid (bij een project alleen dat project), met een knop Terug naar
 * deze lijst (core/backRoute.js). Afgevinkte taken staan niet meer onderaan de lijsten zelf.
 */
export const completedButton = (handlers, route, projectId = null) => h('button', {
  class: 'button button-small button-ghost btn-completed', type: 'button', 'aria-label': t('project.completedMenu'), title: t('project.completedMenu'),
  dataset: { fk: 'list-completed' }, onclick: () => handlers.navigate(withFrom(projectId ? { type: 'completed', id: projectId } : { type: 'completed' }, route)),
}, icon('completed'), h('span', { class: 'btn-label' }, t('nav.completed')));

/** Groepen van een eigen indeling (`groupRows`) als blokken met een kop en het aantal; zonder plek om te slepen of toe te voegen. */
const optionGroups = (groups, make) => groups.map((g) => group({ title: g.title, rows: make(g), total: g.tasks }));

/**
 * @returns {{ title: string, count: number | null, lead: Node | null, actions: Node[], nodes: Node[] }}
 */
export function mainView({ view, route, today, now, showCompleted, handlers, me = null, userName = () => null, pane = 'main' }) {
  const pool = new Map();
  const ctx = { pane, view, today, now, me, userName, subtasks: subtaskCounts(view), comments: commentCounts(view), attachments: attachmentCounts(view), reminders: tasksWithReminder(view, me?.id) };
  // een overzicht (taken uit verschillende projecten): subtaken uit te klappen; een project heeft zijn eigen boom
  const rows = (list, showProject, variant = '') => rowsOf(showProject && !variant ? withSubtasks(list, view) : list, pool, { ...ctx, showProject, variant });
  const finish = (result) => {
    rowCaches[pane === 'side' ? 'side' : 'main'] = pool; // alleen wat nu in beeld is, blijft bewaard
    return result;
  };

  if (Object.hasOwn(viewHooks, route.type)) {
    return finish(viewHooks[route.type]({ view, route, today, now, me, userName, handlers, rows, group, emptyState, pane }));
  }

  if (route.type === 'today') {
    const list = todayView(view, today);
    const total = list.overdue.length + list.today.length;
    const opts = optionsFor(mySettings(view, me?.id), viewKey(route));
    if (opts.sort === 'manual') {
      // je eigen volgorde (slepen of Alt + pijl), daarna wat er nieuw bij kwam in de gewone volgorde
      const order = mySettings(view, me?.id).day_order;
      list.overdue = applyDayOrder(list.overdue, order);
      list.today = applyDayOrder(list.today, order);
    }
    const ordering = isDefaultOptions(opts); // alleen dan is de volgorde die je ziet ook de volgorde die je zet
    const lctx = { view, today, me, userName };
    list.overdue = list.overdue.filter((x) => passesPrio(x, opts.prio));
    list.today = list.today.filter((x) => passesPrio(x, opts.prio));
    const sort = (tasks) => sortTasks(tasks, opts, lctx).map((task) => ({ task }));
    const grouped = groupRows(sort([...list.overdue, ...list.today]), opts.group, lctx);
    return finish({
      title: t('nav.today'),
      count: total,
      lead: icon('today'),
      actions: [optionsButton(handlers, route, opts), completedButton(handlers, route)],
      nodes: grouped
        ? [handlers.todaySummary?.({ view, today }), ...optionGroups(grouped, (g) => rows(g.rows, true)), total === 0 && emptyState({ title: t('view.todayEmptyTitle'), text: t('view.todayEmpty') }), addInline(handlers, { due: 'today' })]
        : [
          handlers.todaySummary?.({ view, today }), // hoeveel je vandaag afvinkte tegenover je doel (ui/productivity.js)
          list.overdue.length > 0 && group({
            title: t('view.overdue'), rows: rows(sort(list.overdue), true), total: list.overdue.length, dayOrder: ordering ? 'overdue' : null,
            // zoals Todoist: alle te late taken in één keer naar een andere dag (met ongedaan maken)
            extra: list.overdue.some((x) => canEditProject(view, x.project_id, me?.id)) && h('button', {
              class: 'link-button group-action', type: 'button', dataset: { fk: 'overdue-reschedule' }, onclick: () => handlers.rescheduleOverdue(),
            }, t('view.reschedule')),
          }),
          group({
            title: formatDayHeading(today, today), rows: rows(sort(list.today), true), total: list.today.length, dayOrder: ordering ? 'today' : null,
            footer: addInline(handlers, { due: 'today' }),
          }),
          total === 0 && emptyState({ title: t('view.todayEmptyTitle'), text: t('view.todayEmpty') }),
        ],
    });
  }

  if (route.type === 'upcoming') {
    const style = upcomingStyle();
    const opts = optionsFor(mySettings(view, me?.id), viewKey(route));
    const switcher = viewSwitch({ styles: ['list', 'calendar'], current: style, onChange: (next) => handlers.setUpcomingStyle(next) });
    if (style === 'calendar') {
      return finish({
        title: t('nav.upcoming'), count: null, lead: icon('upcoming'),
        actions: onPhone() ? [optionsButton(handlers, route, opts), completedButton(handlers, route), switcher] : [completedButton(handlers, route), switcher],
        nodes: [calendarView({ calendarKey: 'upcoming', tasks: [...view.tasks.values()], view, today, handlers, showProject: true, addTarget: {}, canEdit: (task) => canEditProject(view, task.project_id, me?.id) })],
      });
    }
    // zoals Todoist: de week bovenaan, dan Over tijd, dan elke dag (ook lege, om er iets op te zetten); de strook en "Meer dagen" breiden uit
    const thisWeek = startOfCalendarWeek(today);
    const week = upcomingState.week && upcomingState.week >= thisWeek ? upcomingState.week : thisWeek;
    const span = Math.max(upcomingState.span, daysBetween(today, addDays(week, 6)) + 1);
    const all = upcomingDays(view, today, span);
    const keep = (list) => list.filter((x) => passesPrio(x, opts.prio));
    const overdue = keep(all.overdue);
    const days = all.days.map((d) => ({ ...d, tasks: keep(d.tasks) }));
    const lctx = { view, today, me, userName };
    const sorted = (tasks) => sortTasks(tasks, opts, lctx).map((task) => ({ task }));
    const total = overdue.length + days.reduce((sum, d) => sum + d.tasks.length, 0);
    const grouped = groupRows(sorted([...overdue, ...days.flatMap((d) => d.tasks)]), opts.group, lctx);
    const strip = upcomingStrip({ today, week, busy: new Set(days.filter((d) => d.tasks.length > 0).map((d) => d.date)), lastShown: days.at(-1).date, handlers });
    return finish({
      title: t('nav.upcoming'),
      count: total,
      lead: icon('upcoming'),
      actions: [optionsButton(handlers, route, opts), completedButton(handlers, route), switcher],
      nodes: grouped
        ? [strip, ...optionGroups(grouped, (g) => rows(g.rows, true))]
        : [
          strip,
          overdue.length > 0 && group({
            title: t('view.overdue'), rows: rows(sorted(overdue), true), total: overdue.length,
            extra: overdue.some((x) => canEditProject(view, x.project_id, me?.id)) && h('button', {
              class: 'link-button group-action', type: 'button', dataset: { fk: 'upcoming-reschedule' }, onclick: () => handlers.rescheduleOverdue(),
            }, t('view.reschedule')),
          }),
          ...days.map((d) => {
            const el = group({ title: formatDayHeading(d.date, today), rows: rows(sorted(d.tasks), true), total: d.tasks.length, footer: addInline(handlers, { due: d.date }) });
            el.dataset.day = d.date;
            el.classList.add('upcoming-day');
            return el;
          }),
          h('button', {
            class: 'button button-ghost upcoming-more', type: 'button', dataset: { fk: 'upcoming-more' },
            onclick: () => { upcomingState.span = span + UPCOMING_STEP; handlers.refresh(); },
          }, t('upcoming.moreDays')),
        ],
    });
  }

  const opts = optionsFor(mySettings(view, me?.id), viewKey(route));
  const lctx = { view, today, me, userName };
  const pv = projectView(view, route.id, { showCompleted, compare: comparator(opts, lctx) });
  if (!pv) return finish({ title: t('view.projectTitle'), count: null, lead: null, actions: [], nodes: [emptyState({ title: t('view.projectGone') })] });
  if (opts.prio !== 'all') for (const g of pv.groups) g.tasks = g.tasks.filter((x) => passesPrio(x.task, opts.prio));
  const project = pv.project;
  const inbox = isInboxId(project.id);
  const open = pv.groups.reduce((sum, g) => sum + g.tasks.filter((x) => !x.task.checked).length, 0);
  const total = pv.groups.reduce((sum, g) => sum + g.tasks.length, 0);
  const comments = projectCommentCount(view, project.id);
  const headButton = (cls, iconName, label, onclick, extra = {}) => h('button', { class: `button button-small button-ghost ${cls}`, type: 'button', onclick, ...extra },
    icon(iconName), h('span', { class: 'btn-label' }, label));
  const style = viewStyleOf(project);
  // een project dat je alleen leest: niets toevoegen, slepen of indelen. De weergave kiest iedereen voor zichzelf (in een gedeeld
  // project een eigen voorkeur, zie server/projectPrefs.ts).
  const readOnly = !canEditProject(view, project.id, me?.id);
  const actions = [
    (style === 'list' || onPhone()) && optionsButton(handlers, route, opts), // op een telefoon staat Lijst/Bord/Kalender in dat venster
    viewSwitch({ styles: VIEW_STYLES, current: style, onChange: (next) => handlers.setViewStyle(project, next) }),
    // op een telefoon past er niet nog een knop naast de naam; daar staat Voltooide taken bekijken in het menu ⋯ (de Inbox heeft dat niet)
    (inbox || !onPhone()) && completedButton(handlers, route, project.id),
    headButton('btn-comments', 'comment', comments > 0 ? t('comment.projectButtonCount', { count: comments }) : t('comment.projectButton'), () => handlers.projectComments(project), { 'aria-label': t('comment.projectButtonLabel', { count: comments }) }),
    !inbox && headButton('btn-share', readOnly ? 'eye' : 'users', readOnly ? t('project.members') : isShared(view, project.id) ? t('project.shared') : t('project.share'), () => handlers.shareProject(project)),
    !inbox && headButton('btn-menu', 'more', t('project.menu'), () => handlers.projectMenu(project)),
  ];
  const archived = isArchivedProject(view, project.id) || readOnly; // vanaf hier: niets toevoegen of verplaatsen
  const addTarget = (section) => ({ projectId: project.id, sectionId: section?.id ?? null });
  const banner = readOnly
    ? h('div', { class: 'banner banner-readonly', role: 'status', dataset: { fk: 'readonly-banner' } }, icon('eye'), h('span', {}, t('readonly.banner')))
    : archived && h('div', { class: 'banner', role: 'status' }, h('span', {}, t('project.archivedBanner')), h('button', { class: 'button button-small', type: 'button', onclick: () => handlers.restoreProject(project) }, t('project.restore')));
  if (style === 'board') {
    const board = boardColumns(view, project.id, { showCompleted });
    return finish({
      title: project.name, count: open, lead: inbox ? icon('inbox') : dot(project.color, 'dot-large'), actions,
      nodes: [
        banner,
        sharedWith(view, project.id, me, userName),
        projectDescription(project),
        boardView({ project, columns: board.columns, readOnly: archived, handlers, cards: (tasks) => rows(tasks.map((task) => ({ task })), false, 'card') }),
      ],
    });
  }
  if (style === 'calendar') {
    return finish({
      title: project.name, count: open, lead: inbox ? icon('inbox') : dot(project.color, 'dot-large'), actions,
      nodes: [
        banner,
        sharedWith(view, project.id, me, userName),
        projectDescription(project),
        calendarView({
          calendarKey: `project:${project.id}`, tasks: [...view.tasks.values()].filter((x) => x.project_id === project.id), view, today, handlers,
          showProject: false, addTarget: { projectId: project.id }, readOnly: archived,
        }),
      ],
    });
  }
  // een eigen sortering of indeling: de plekken om te slepen vervallen (de volgorde is dan niet de eigen volgorde)
  const grouped = groupRows(pv.groups.flatMap((g) => g.tasks), opts.group, lctx);
  const dropHere = (target) => (archived || !isDefaultOptions(opts) ? null : target);
  const sectionGroups = grouped ? grouped.map((g) => group({
    title: g.title, total: g.tasks,
    rows: rows(readOnly ? g.rows.map((r, i) => ({ ...r, hasChildren: (g.rows[i + 1]?.depth ?? 0) > r.depth, collapsed: false })) : foldRows(g.rows), false),
  })) : pv.groups.map((g) => {
    // een lezer klapt niets in of uit (dat hoort bij de taak, voor iedereen): hij ziet alles uitgeklapt
    const folded = readOnly ? g.tasks.map((r, i) => ({ ...r, hasChildren: (g.tasks[i + 1]?.depth ?? 0) > r.depth, collapsed: false })) : foldRows(g.tasks);
    const items = rows(folded, false);
    if (!g.section) {
      return (folded.length > 0 || pv.groups.length > 1) && group({ title: null, rows: items, total: g.tasks.length, footer: !archived && addInline(handlers, addTarget(null)), drop: dropHere({ projectId: project.id }) });
    }
    const section = g.section;
    return group({
      title: section.name, rows: items, total: g.tasks.length, description: section.description,
      collapsible: readOnly ? null : { collapsed: Boolean(section.is_collapsed), fk: `section:${section.id}`, toggle: () => handlers.toggleSection(section) },
      extra: !readOnly && h('button', { class: 'icon-button group-more', type: 'button', 'aria-label': t('section.editLabel', { name: section.name }), title: t('section.editLabel', { name: section.name }), dataset: { fk: `sectionmenu:${section.id}` }, onclick: () => handlers.sectionMenu(section) }, icon('more')),
      footer: !archived && addInline(handlers, addTarget(section)),
      drop: dropHere({ projectId: project.id, sectionId: section.id }),
      moveSection: !readOnly && dropHere(section.id),
    });
  });
  return finish({
    title: project.name,
    count: open,
    lead: inbox ? icon('inbox') : dot(project.color, 'dot-large'),
    actions,
    nodes: [
      banner,
      sharedWith(view, project.id, me, userName),
      projectDescription(project),
      ...sectionGroups,
      total === 0 && pv.groups.length === 1 && emptyState({
        title: t('view.projectEmptyTitle'), text: t('view.projectEmpty'), action: archived ? null : h('button', { class: 'button button-primary', type: 'button', onclick: () => handlers.quickAdd(addTarget(null)) }, t('quick.addTask')),
      }),
      !archived && h('div', { class: 'toolbar' },
        h('button', { class: 'button button-small button-ghost', type: 'button', onclick: () => handlers.addSection(project) }, icon('plus'), t('section.add'))),
      // geen knop "Voltooide taken tonen" onderaan (zoals bij Todoist): afgevinkte taken staan in Project… › Voltooide taken
      // bekijken, of tijdelijk in de lijst met de schakelaar in Sorteren
    ],
  });
}
