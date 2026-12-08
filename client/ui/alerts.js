// Het scherm Herinneringen (SPEC 5r), zoals een herinneringen-app: losse herinneringen, geen taken. Bovenaan zoeken
// en Gepland / Afgelopen; de geplande in de groepen Vandaag, Morgen, De komende 7 dagen en Later, op volgorde van de volgende keer.
// Per regel de tijd groot links, de titel, het begin van de beschrijving, de herhaling, de vooraankondiging en de labels; achter
// "Meer" Bewerken, Volgende overslaan, Afronden, Kopie maken en Verwijderen. In de zijbalk "Herinneringen" met het aantal geplande, en
// zolang je daar bent ook Afgelopen en de labels.
//
// Route: `{ type: 'alerts' }` voor de geplande, of met `id`: 'done' (afgelopen en afgerond) of 'label:<label-id>'. Bewerken doet
// ui/alertEditor.js, in een venster. Op Android en de desktop gaat een herinnering af als pop-up; in de browser als melding.

import { alertHeadline, describeRepeat, durationText, isRepeating } from '../../shared/alerts.js';
import { alertCounts, alertGroups, alertLabels, alertList, isMyAlert, nowFloating, scopeOfAlertRoute, skipNext, whenText } from '../core/alerts.js';
import { colorClass } from '../core/colors.js';
import { clockText, formatDate } from '../core/format.js';
import { getLanguage, t } from '../core/i18n.js';
import { confirmDialog, h, menuDialog, toast } from './dom.js';
import { icon } from './icons.js';
import { openAlertEditor } from './alertEditor.js';
import { sidebarHooks, viewHooks } from './render.js';

/** De koppen van de groepen (letterlijke sleutels, zie client/core/i18n.test.js). */
const GROUP_TEXT = { today: () => t('alert.group.today'), tomorrow: () => t('alert.group.tomorrow'), week: () => t('alert.group.week'), later: () => t('alert.group.later') };

export const isAlertsRoute = (route) => Boolean(route) && route.type === 'alerts';

/**
 * @param {{
 *   store: import('../core/store.js').Store, actions: object,
 *   handlers: { navigate: (route: object) => void, refresh: () => void, openBeside?: (route: object) => void },
 *   getRoute: () => object,
 * }} options
 * @returns {{ newAlert: (labelId?: string | null) => Promise<string | null>, openAlert: (id: string) => void }}
 */
export function installAlerts({ store, actions, handlers, getRoute }) {
  const lang = () => (getLanguage() === 'en' ? 'en' : 'nl');

  // Zoeken per kolom: links ('main') en, met twee lijsten naast elkaar, rechts ('side'; zie core/split.js). Het zoekveld blijft
  // hetzelfde element bij elke keer tekenen; app.js zet de focus terug via `data-fk`.
  function makePane() {
    const st = { query: '', composing: false };
    st.search = h('input', { class: 'field alert-search', type: 'search', autocomplete: 'off', maxLength: 200, dataset: { fk: 'alerts-search' } });
    st.search.addEventListener('input', () => {
      st.query = st.search.value;
      if (!st.composing) handlers.refresh();
    });
    st.search.addEventListener('compositionstart', () => { st.composing = true; });
    st.search.addEventListener('compositionend', () => { st.composing = false; st.query = st.search.value; handlers.refresh(); });
    return st;
  }
  const panes = { main: makePane(), side: makePane() };
  const paneOf = (pane) => panes[pane === 'side' ? 'side' : 'main'];

  // ---------- handelingen ----------
  /** Een nieuwe herinnering, met het label van het scherm al gekozen. */
  async function newAlert(labelId = null) {
    if (!store.ready || !store.me) return null;
    const here = getRoute();
    const fromRoute = isAlertsRoute(here) ? scopeOfAlertRoute(here).labelId : null;
    const id = await openAlertEditor({ store, actions, labelId: labelId ?? fromRoute });
    if (id && isAlertsRoute(here) && scopeOfAlertRoute(here).scope === 'done') handlers.navigate({ type: 'alerts' }); // de nieuwe staat bij Gepland
    return id;
  }
  const edit = (alert) => openAlertEditor({ store, actions, alertId: alert.id });

  async function skip(alert) {
    const s = skipNext(alert, nowFloating());
    if (!s) return;
    const today = nowFloating().slice(0, 10);
    const ok = await confirmDialog({ title: t('alert.skipTitle'), text: t('alert.skipText', { when: whenText(s.skipped, today) }), okText: t('alert.skip'), danger: false });
    if (!ok) return;
    await actions.skipAlertUntil(alert.id, s.skip_until);
    const previous = alert.skip_until ?? null;
    toast(s.next ? t('alert.skipped', { when: whenText(s.next, today) }) : t('alert.skippedLast'), {
      action: { label: t('alert.undo'), run: () => actions.skipAlertUntil(alert.id, previous) },
    });
  }

  async function complete(alert) {
    const ok = await confirmDialog({
      title: t('alert.completeTitle'), text: isRepeating(alert) ? t('alert.completeRepeatText') : t('alert.completeText'), okText: t('alert.complete'), danger: false,
    });
    if (!ok) return;
    await actions.completeAlert(alert.id);
    toast(t('alert.completed'), { action: { label: t('alert.undo'), run: () => actions.reopenAlert(alert.id) } });
  }

  async function reopen(alert, state) {
    // afgerond en er komt nog een keer: gewoon weer aan; afgelopen (geen volgende keer): een nieuw tijdstip kiezen
    if (state === 'done' && alertList({ alerts: new Map([[alert.id, { ...alert, done_at: null }]]) }, { now: nowFloating() }).length > 0) {
      await actions.reopenAlert(alert.id);
      toast(t('alert.reopened'));
      return;
    }
    await edit(alert);
  }

  async function remove(alert) {
    const ok = await confirmDialog({ title: t('alert.deleteTitle'), text: t('alert.deleteText'), okText: t('common.delete') });
    if (!ok) return;
    await actions.deleteAlerts([alert.id]);
    toast(t('alert.deleted'));
  }

  async function more(alert, state) {
    const active = state === 'active';
    const items = [
      { value: 'edit', label: t('alert.edit') },
      active && isRepeating(alert) && skipNext(alert, nowFloating()) && { value: 'skip', label: t('alert.skip') },
      active && { value: 'complete', label: isRepeating(alert) ? t('alert.completeRepeat') : t('alert.complete') },
      !active && { value: 'reopen', label: t('alert.reopen') },
      { value: 'copy', label: t('alert.copy') },
      { value: 'delete', label: t('common.delete'), danger: true },
    ].filter(Boolean);
    const choice = await menuDialog({ title: alertHeadline(alert) || t('alert.title'), items });
    if (choice === 'edit') await edit(alert);
    else if (choice === 'skip') await skip(alert);
    else if (choice === 'complete') await complete(alert);
    else if (choice === 'reopen') await reopen(alert, state);
    else if (choice === 'copy') await openAlertEditor({ store, actions, copyOf: alert });
    else if (choice === 'delete') await remove(alert);
  }

  // ---------- de zijbalk ----------
  sidebarHooks.push(({ extra }) => {
    if (!extra || !store.ready || !store.me) return;
    const route = getRoute();
    const here = isAlertsRoute(route);
    const now = nowFloating();
    const counts = alertCounts(store.view, now, store.userId);
    const { scope, labelId } = scopeOfAlertRoute(route);
    const item = (target, iconName, label, count, active, fk, sub = false) => h('button', {
      class: `nav-item${sub ? ' nav-sub-item' : ''}${active ? ' active' : ''}`, type: 'button', 'aria-current': active ? 'page' : null, dataset: { fk },
      onclick: (e) => ((e.ctrlKey || e.metaKey) && handlers.openBeside ? handlers.openBeside(target) : handlers.navigate(target)),
    }, iconName ? icon(iconName) : h('span', { class: 'nav-hash', 'aria-hidden': 'true' }, '#'), h('span', { class: 'nav-label' }, label), count > 0 && h('span', { class: 'nav-count' }, String(count)));
    const nodes = [item({ type: 'alerts' }, 'alarm', t('alert.title'), counts.active, here && scope === 'active' && !labelId, 'nav-alerts')];
    if (here) {
      nodes.push(h('div', { class: 'nav-sub nav-sub-alerts', role: 'group', 'aria-label': t('alert.title') },
        item({ type: 'alerts', id: 'done' }, 'completed', t('alert.scope.done'), counts.done, scope === 'done', 'nav-alerts-done', true),
        alertLabels(store.view, now, store.userId).map(({ label, count }) => item({ type: 'alerts', id: `label:${label.id}` }, null, label.name, count, labelId === label.id, `nav-alerts-label:${label.id}`, true))));
    }
    extra.before(...nodes);
  });

  // ---------- het scherm ----------
  function row({ alert, state, next }, view, today) {
    const shown = next ?? alert.at; // afgelopen: de eerste keer (eenmalig) of het begin
    const labels = (alert.labels ?? []).map((id) => view.labels.get(id)).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    const headline = alertHeadline(alert) || t('alert.untitled');
    const firstLine = alert.title?.trim() ? String(alert.description ?? '').split('\n').map((l) => l.trim()).find(Boolean) : null;
    const repeat = isRepeating(alert);
    const when = whenText(shown, today);
    return h('li', { class: `alert-row alert-${state}`, dataset: { id: alert.id } },
      h('button', {
        class: 'alert-open', type: 'button', dataset: { fk: `alert:${alert.id}` },
        'aria-label': `${headline}, ${state === 'active' ? t('alert.nextAt', { when }) : state === 'done' ? t('alert.state.done') : t('alert.state.ended')}`,
        onclick: () => edit(alert),
      }),
      h('div', { class: 'alert-time', 'aria-hidden': 'true' },
        h('span', { class: 'alert-clock' }, clockText(shown.slice(11, 16))),
        h('span', { class: 'alert-when-day' }, formatDate(shown.slice(0, 10), today))),
      h('div', { class: 'alert-main' },
        h('span', { class: 'alert-headline' }, headline),
        firstLine && h('span', { class: 'alert-snippet' }, firstLine),
        h('span', { class: 'alert-meta' },
          h('span', { class: `alert-meta-item${repeat ? ' alert-meta-repeat' : ''}` }, icon(repeat ? 'repeat' : 'alarm'), describeRepeat(alert, lang())),
          alert.advance && h('span', { class: 'alert-meta-item', title: t('alert.advanceBefore', { time: durationText(alert.advance, lang()) }) }, icon('bell'), durationText(alert.advance, lang())),
          state === 'done' && h('span', { class: 'alert-meta-item alert-meta-state' }, icon('completed'), t('alert.state.done')),
          state === 'ended' && h('span', { class: 'alert-meta-item alert-meta-state' }, t('alert.state.ended')),
          labels.map((l) => h('span', { class: 'alert-meta-item alert-tag' }, h('span', { class: `note-tag-hash ${colorClass(l.color)}`, 'aria-hidden': 'true' }, '#'), l.name)))),
      h('button', {
        class: 'icon-button alert-more', type: 'button', 'aria-label': t('alert.moreFor', { name: headline }), title: t('alert.more'), 'aria-haspopup': 'dialog', dataset: { fk: `alert-more:${alert.id}` },
        onclick: () => more(alert, state),
      }, icon('more')));
  }

  viewHooks.alerts = (ctx) => {
    const { view, route, emptyState } = ctx;
    const state = paneOf(ctx.pane);
    const { search } = state;
    const { scope, labelId } = scopeOfAlertRoute(route);
    const label = labelId ? view.labels.get(labelId) : null;
    const now = nowFloating();
    const today = now.slice(0, 10);
    const list = alertList(view, { scope, labelId: label ? labelId : null, query: state.query, now, userId: store.userId });
    search.placeholder = scope === 'done' ? t('alert.searchDone') : t('alert.searchPlaceholder');
    search.setAttribute('aria-label', search.placeholder);
    if (search.value !== state.query) search.value = state.query;
    const counts = alertCounts(view, now, store.userId);

    const tabs = !label && h('div', { class: 'note-seg alert-tabs', role: 'tablist', 'aria-label': t('alert.title') },
      [['active', { type: 'alerts' }, t('alert.scope.active'), counts.active], ['done', { type: 'alerts', id: 'done' }, t('alert.scope.done'), counts.done]].map(([key, target, text, n]) => h('button', {
        type: 'button', role: 'tab', class: `note-seg-option${scope === key ? ' active' : ''}`, 'aria-selected': String(scope === key), dataset: { fk: `alerts-tab:${key}` },
        onclick: () => handlers.navigate(target),
      }, text, n > 0 && h('span', { class: 'alert-tab-count' }, String(n)))));

    const searching = Boolean(state.query.trim());
    const empty = list.length === 0 && (searching
      ? emptyState({ title: t('alert.noResultsFor', { query: state.query.trim() }), text: t('alert.noResults'), action: h('button', { class: 'button', type: 'button', onclick: () => { state.query = ''; search.value = ''; handlers.refresh(); search.focus(); } }, t('alert.clearSearch')) })
      : scope === 'done' ? emptyState({ title: t('alert.doneEmptyTitle'), text: t('alert.doneEmpty') })
        : emptyState({ title: t('alert.emptyTitle'), text: t('alert.empty'), action: h('button', { class: 'button button-primary', type: 'button', dataset: { fk: 'alerts-empty-new' }, onclick: () => newAlert() }, t('alert.new')) }));

    const section = (key, title, items) => h('section', { class: 'alert-group', dataset: { group: key } },
      title && h('h2', { class: 'alert-group-title' }, title, h('span', { class: 'alert-group-count' }, String(items.length))),
      h('ul', { class: 'alert-list' }, items.map((x) => row(x, view, today))));
    const board = scope === 'done'
      ? section('done', null, list)
      : alertGroups(list, now).map((g) => section(g.key, GROUP_TEXT[g.key](), g.items));

    return {
      title: label ? label.name : scope === 'done' ? t('alert.scope.done') : t('alert.title'),
      count: null,
      lead: label ? h('span', { class: `nav-hash ${colorClass(label.color)}`, 'aria-hidden': 'true' }, '#') : icon(scope === 'done' ? 'completed' : 'alarm'),
      actions: [
        h('button', { class: 'button button-small button-primary', type: 'button', dataset: { fk: 'alerts-new' }, onclick: () => newAlert() }, icon('plus'), h('span', { class: 'btn-label' }, t('alert.new'))),
      ],
      nodes: [
        h('div', { class: 'alert-tools' }, tabs, search),
        empty || h('div', { class: 'alert-board', 'aria-label': t('alert.listLabel') }, board),
      ],
    };
  };

  // Een herinnering openen vanuit een melding: zodra de gegevens er zijn (de eerste sync kan nog lopen), hooguit 30 seconden wachten.
  let pending = null;
  const tryPending = () => {
    if (!pending) return;
    if (Date.now() - pending.since > 30_000) { pending = null; return; }
    if (!store.ready || !store.view.alerts.has(pending.id) || document.querySelector('dialog[open]')) return;
    const id = pending.id;
    pending = null;
    const alert = store.view.alerts.get(id);
    if (!isMyAlert(alert, store.userId)) return;
    handlers.navigate({ type: 'alerts' });
    openAlertEditor({ store, actions, alertId: id });
  };
  store.subscribe(tryPending);
  function openAlert(id) {
    pending = { id, since: Date.now() };
    tryPending();
  }

  return { newAlert, openAlert };
}
