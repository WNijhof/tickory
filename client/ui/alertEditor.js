// Het venster van een losse herinnering (Herinneringen, SPEC 5r): nieuw, bewerken of een kopie. Zoals in een herinneringen-app:
// een titel en een beschrijving, de datum en tijd (met snelle keuzes: over 10 minuten, over een uur, vanavond, morgenochtend, maandag),
// herhalen (elk uur, elke dag, week, maand of jaar, elke zoveelste, op welke weekdagen, de hoeveelste weekdag of welke datums van de
// maand), tot en met een einddatum, een vooraankondiging en labels. Onderaan staat wat er gaat gebeuren: de herhaling in woorden
// en de volgende keren.
//
// Het rekenwerk is gedeeld met de server en de Android-app (shared/alerts.js); hier wordt alleen het formulier opgebouwd.

import { ALERT_ADVANCE_PRESETS, ALERT_FREQS, ALERT_LIMITS, alertAdvanceAt, alertAtCheck, alertRepeatCheck, alertTimes, alertUntilCheck, describeRepeat, durationText, nextAlertAt } from '../../shared/alerts.js';
import { defaultStart, nowFloating, quickStarts, whenText } from '../core/alerts.js';
import { colorClass } from '../core/colors.js';
import { formatDate } from '../core/format.js';
import { getLanguage, t } from '../core/i18n.js';
import { isForeignLabel } from '../core/selectors.js';
import { confirmDialog, h, openDialog, toast } from './dom.js';
import { icon } from './icons.js';

const NTH_CHOICES = [1, 2, 3, 4, -1];
const FAR = '2200-12-31T23:59';

// De teksten per keuze, met letterlijke sleutels (zie client/core/i18n.test.js); pas opgezocht als ze nodig zijn.
const QUICK_TEXT = {
  in10: () => t('alert.quick.tenMinutes'), in60: () => t('alert.quick.hour'), tonight: () => t('alert.quick.tonight'),
  tomorrow: () => t('alert.quick.tomorrow'), monday: () => t('alert.quick.monday'),
};
const FREQ_TEXT = {
  hourly: () => t('alert.freq.hourly'), daily: () => t('alert.freq.daily'), weekly: () => t('alert.freq.weekly'),
  monthly: () => t('alert.freq.monthly'), yearly: () => t('alert.freq.yearly'),
};
/** Het woord achter "Elke [n]": enkelvoud bij 1, anders meervoud (het getal staat in het invulveld ervoor). */
const UNIT_TEXT = {
  hourly: (n) => (n === 1 ? t('alert.unit.hour') : t('alert.unit.hours')), daily: (n) => (n === 1 ? t('alert.unit.day') : t('alert.unit.days')),
  weekly: (n) => (n === 1 ? t('alert.unit.week') : t('alert.unit.weeks')), monthly: (n) => (n === 1 ? t('alert.unit.month') : t('alert.unit.months')),
  yearly: (n) => (n === 1 ? t('alert.unit.year') : t('alert.unit.years')),
};
/** Per ISO-weekdag (index 0 = maandag): de korte en de lange naam. */
const DAY_SHORT = [() => t('alert.day.mon'), () => t('alert.day.tue'), () => t('alert.day.wed'), () => t('alert.day.thu'), () => t('alert.day.fri'), () => t('alert.day.sat'), () => t('alert.day.sun')];
const DAY_LONG = [() => t('alert.dayLong.mon'), () => t('alert.dayLong.tue'), () => t('alert.dayLong.wed'), () => t('alert.dayLong.thu'), () => t('alert.dayLong.fri'), () => t('alert.dayLong.sat'), () => t('alert.dayLong.sun')];
const NTH_TEXT = { 1: () => t('alert.nth.first'), 2: () => t('alert.nth.second'), 3: () => t('alert.nth.third'), 4: () => t('alert.nth.fourth'), '-1': () => t('alert.nth.last') };
/** De fouten van valueOf() als tekst. */
export const ERROR_TEXT = {
  title: () => t('alert.errorTitle'), at: () => t('alert.errorAt'), repeat: () => t('alert.errorRepeat'), dates: () => t('alert.errorDates'),
  until: () => t('alert.errorUntil'), untilBefore: () => t('alert.errorUntilBefore'), noNext: () => t('alert.errorNoNext'), past: () => t('alert.errorPast'),
};

/** ISO-weekdag (1 = maandag) van 'YYYY-MM-DD'. */
const isoWeekday = (date) => {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};
/** De hoeveelste deze weekdag in de maand is (1-4), of -1 als het de laatste is en de vijfde zou zijn. */
const nthOf = (date) => {
  const day = Number(date.slice(8, 10));
  const n = Math.ceil(day / 7);
  return n >= 5 ? -1 : n;
};

/**
 * Het formulier als waarden (zonder scherm), en terug: voor bewerken en kopiëren, en om te testen.
 * @param {object | null} alert een bestaande herinnering, of null voor een nieuwe
 * @param {string} now zwevend tijdstip
 */
export function formOf(alert, now) {
  const at = alert?.at ?? defaultStart(now);
  const rule = alert?.repeat && alertRepeatCheck(alert.repeat) === null ? alert.repeat : null;
  const date = at.slice(0, 10);
  const form = {
    title: alert?.title ?? '',
    description: alert?.description ?? '',
    date,
    time: at.slice(11, 16),
    freq: rule?.freq ?? '',
    interval: rule?.interval ?? 1,
    weekdays: new Set(rule?.byweekday ?? []),
    monthMode: 'day',
    monthDates: new Set(rule?.bymonthday ?? []),
    nth: rule?.nth ?? nthOf(date),
    nthDay: rule?.nth !== undefined && rule?.byweekday ? rule.byweekday[0] : isoWeekday(date),
    untilOn: Boolean(rule && alert?.until),
    until: alert?.until ?? '',
    advance: alert?.advance ?? 0,
    labels: new Set(alert?.labels ?? []),
  };
  if (rule?.freq === 'monthly') form.monthMode = rule.nth !== undefined ? 'nth' : rule.bymonthday ? 'dates' : 'day';
  return form;
}

/** De herhaling uit het formulier: null (eenmalig) of een regel zoals shared/alerts.js die kent. */
export function repeatOf(form) {
  if (!form.freq) return null;
  const rule = { freq: form.freq };
  const n = Math.trunc(Number(form.interval));
  if (Number.isFinite(n) && n > 1) rule.interval = Math.min(n, ALERT_LIMITS.interval);
  const days = [...form.weekdays].sort((a, b) => a - b);
  if ((form.freq === 'weekly' || form.freq === 'hourly') && days.length > 0 && days.length < 7) rule.byweekday = days;
  if (form.freq === 'weekly' && days.length === 7) rule.byweekday = days; // elke dag van de week: zo gekozen, zo bewaard
  if (form.freq === 'monthly') {
    if (form.monthMode === 'nth') { rule.byweekday = [form.nthDay]; rule.nth = form.nth; }
    if (form.monthMode === 'dates' && form.monthDates.size > 0) rule.bymonthday = [...form.monthDates].sort((a, b) => a - b);
  }
  return rule;
}

/**
 * Wat er bewaard wordt, of een fout (een sleutel van ERROR_TEXT). `strict`: het moet nog een keer afgaan (bij een nieuwe herinnering, of
 * als het tijdstip of de herhaling is veranderd).
 * @returns {{ error: string } | { value: { title: string, description: string, at: string, repeat: object | null, until: string | null, advance: number | null, labels: string[] }, next: string | null }}
 */
export function valueOf(form, now, strict = true) {
  const title = form.title.trim().slice(0, ALERT_LIMITS.title);
  const description = form.description.trim().slice(0, ALERT_LIMITS.description);
  if (!title && !description) return { error: 'title' };
  const at = `${form.date}T${form.time}`;
  if (alertAtCheck(at) !== null) return { error: 'at' };
  const repeat = repeatOf(form);
  if (repeat && alertRepeatCheck(repeat) !== null) return { error: 'repeat' };
  if (repeat?.freq === 'monthly' && form.monthMode === 'dates' && !repeat.bymonthday) return { error: 'dates' };
  let until = null;
  if (repeat && form.untilOn) {
    if (alertUntilCheck(form.until) !== null) return { error: 'until' };
    if (form.until < form.date) return { error: 'untilBefore' };
    until = form.until;
  }
  const advance = Number(form.advance) > 0 ? Math.min(Math.trunc(Number(form.advance)), ALERT_LIMITS.advance) : null;
  const value = { title, description, at, repeat, until, advance, labels: [...form.labels] };
  const next = nextAlertAt({ ...value, skip_until: null }, now);
  if (strict && !next) return { error: repeat ? 'noNext' : 'past' };
  return { value, next };
}

/** Is het tijdstip, de herhaling of de einddatum anders dan bij `existing`? (Een nieuwe herinnering: altijd.) */
export function timingChanged(form, existing) {
  if (!existing) return true;
  const repeat = repeatOf(form);
  const until = repeat && form.untilOn ? form.until : null;
  return `${form.date}T${form.time}` !== existing.at || JSON.stringify(repeat) !== JSON.stringify(existing.repeat ?? null) || (until ?? null) !== (existing.until ?? null);
}

/**
 * Opent het venster. Geeft het id van de bewaarde herinnering terug, of null (geannuleerd of verwijderd).
 * @param {{ store: object, actions: object, alertId?: string | null, copyOf?: object | null, labelId?: string | null }} options
 */
export function openAlertEditor({ store, actions, alertId = null, copyOf = null, labelId = null }) {
  const existing = alertId ? store.view.alerts.get(alertId) ?? null : null;
  if (alertId && !existing) return Promise.resolve(null);
  const lang = getLanguage() === 'en' ? 'en' : 'nl';
  const startNow = nowFloating();
  const source = existing ?? (copyOf ? { ...copyOf, at: nextAlertAt(copyOf, startNow) ?? defaultStart(startNow) } : null);
  const form = formOf(source, startNow);
  if (!existing && !copyOf && labelId && store.view.labels.has(labelId)) form.labels.add(labelId);

  return openDialog((finish) => {
    const field = (props) => h('input', { class: 'field', ...props });
    const title = field({ type: 'text', value: form.title, maxLength: ALERT_LIMITS.title, placeholder: t('alert.titlePlaceholder'), 'aria-label': t('alert.titleLabel'), dataset: { fk: 'alert-title' }, autocomplete: 'off' });
    title.addEventListener('input', () => { form.title = title.value; drawPreview(); });
    const description = h('textarea', { class: 'field alert-description-field', rows: 3, maxLength: ALERT_LIMITS.description, placeholder: t('alert.descriptionPlaceholder'), 'aria-label': t('alert.descriptionLabel'), dataset: { fk: 'alert-description' } });
    description.value = form.description;
    description.addEventListener('input', () => { form.description = description.value; drawPreview(); });

    // ---------- datum en tijd ----------
    const date = field({ type: 'date', value: form.date, min: '2000-01-01', max: '2200-12-31', 'aria-label': t('alert.date'), dataset: { fk: 'alert-date' }, required: true });
    const time = field({ type: 'time', value: form.time, 'aria-label': t('alert.time'), dataset: { fk: 'alert-time' }, required: true });
    const onWhen = () => {
      if (date.value) form.date = date.value;
      if (time.value) form.time = time.value.slice(0, 5);
      // een nieuwe datum: de weekdag voor "elke week" en de hoeveelste voor "elke maand" schuiven mee zolang je ze niet koos
      if (form.freq === 'weekly' && form.weekdays.size <= 1) form.weekdays = new Set([isoWeekday(form.date)]);
      if (form.monthMode !== 'nth') { form.nth = nthOf(form.date); form.nthDay = isoWeekday(form.date); }
      drawRepeat();
      drawPreview();
    };
    date.addEventListener('change', onWhen);
    time.addEventListener('change', onWhen);
    const quick = h('div', { class: 'alert-quick', role: 'group', 'aria-label': t('alert.quick') },
      quickStarts(startNow).map((q) => h('button', {
        type: 'button', class: 'alert-chip', dataset: { fk: `alert-quick:${q.key}` },
        title: whenText(q.at, startNow.slice(0, 10)),
        onclick: () => { date.value = q.at.slice(0, 10); time.value = q.at.slice(11, 16); onWhen(); },
      }, QUICK_TEXT[q.key]())));

    // ---------- herhalen ----------
    const freq = h('select', { class: 'field', 'aria-label': t('alert.repeat'), dataset: { fk: 'alert-freq' } },
      h('option', { value: '' }, t('alert.freq.none')),
      ALERT_FREQS.map((f) => h('option', { value: f }, FREQ_TEXT[f]())));
    freq.value = form.freq;
    freq.addEventListener('change', () => {
      form.freq = freq.value;
      if (form.freq === 'weekly' && form.weekdays.size === 0) form.weekdays = new Set([isoWeekday(form.date)]);
      if (form.freq === 'hourly' && form.weekdays.size === 1 && [...form.weekdays][0] === isoWeekday(form.date)) form.weekdays = new Set();
      drawRepeat();
      drawPreview();
    });
    const repeatBox = h('div', { class: 'alert-repeat-options' });

    const dayToggles = (label) => h('div', { class: 'alert-days', role: 'group', 'aria-label': label },
      DAY_SHORT.map((short, i) => {
        const d = i + 1;
        const on = form.weekdays.has(d);
        return h('button', {
          type: 'button', class: `alert-day${on ? ' active' : ''}`, 'aria-pressed': String(on), title: DAY_LONG[i](), dataset: { fk: `alert-day:${d}` },
          onclick: () => {
            if (form.weekdays.has(d)) form.weekdays.delete(d);
            else form.weekdays.add(d);
            if (form.freq === 'weekly' && form.weekdays.size === 0) form.weekdays.add(isoWeekday(form.date)); // minstens één dag
            drawRepeat();
            drawPreview();
          },
        }, short());
      }));

    function drawRepeat() {
      repeatBox.replaceChildren();
      if (!form.freq) return;
      const every = field({ type: 'number', min: 1, max: ALERT_LIMITS.interval, step: 1, value: String(form.interval), class: 'field alert-interval', 'aria-label': t('alert.interval'), dataset: { fk: 'alert-interval' } });
      const unit = h('span', {}, UNIT_TEXT[form.freq](form.interval));
      every.addEventListener('input', () => {
        const n = Math.trunc(Number(every.value));
        form.interval = Number.isFinite(n) && n >= 1 ? Math.min(n, ALERT_LIMITS.interval) : 1;
        unit.textContent = UNIT_TEXT[form.freq](form.interval);
        drawPreview();
      });
      repeatBox.append(h('label', { class: 'alert-every' }, t('alert.every'), every, unit));
      if (form.freq === 'weekly') repeatBox.append(dayToggles(t('alert.onDays')));
      if (form.freq === 'hourly') repeatBox.append(h('p', { class: 'hint' }, t('alert.hourlyDays')), dayToggles(t('alert.onlyDays')));
      if (form.freq === 'monthly') {
        const mode = (value, label, extra = null) => h('label', { class: 'check-row alert-month-mode' },
          h('input', { type: 'radio', name: 'alert-month', value, checked: form.monthMode === value, dataset: { fk: `alert-month:${value}` }, onchange: () => { form.monthMode = value; drawRepeat(); drawPreview(); } }),
          h('span', {}, label), extra);
        const nthSelect = h('select', { class: 'field field-inline', 'aria-label': t('alert.nth'), dataset: { fk: 'alert-nth' } },
          NTH_CHOICES.map((n) => h('option', { value: String(n), selected: n === form.nth }, NTH_TEXT[n]())));
        nthSelect.addEventListener('change', () => { form.nth = Number(nthSelect.value); form.monthMode = 'nth'; drawRepeat(); drawPreview(); });
        const daySelect = h('select', { class: 'field field-inline', 'aria-label': t('alert.weekday'), dataset: { fk: 'alert-nth-day' } },
          DAY_LONG.map((long, i) => h('option', { value: String(i + 1), selected: i + 1 === form.nthDay }, long())));
        daySelect.addEventListener('change', () => { form.nthDay = Number(daySelect.value); form.monthMode = 'nth'; drawRepeat(); drawPreview(); });
        repeatBox.append(h('div', { class: 'alert-month', role: 'radiogroup', 'aria-label': t('alert.monthHow') },
          mode('day', t('alert.month.day', { day: Number(form.date.slice(8, 10)) })),
          mode('nth', t('alert.month.nth'), h('span', { class: 'alert-month-nth' }, nthSelect, daySelect)),
          mode('dates', t('alert.month.dates'))));
        if (form.monthMode === 'dates') {
          repeatBox.append(h('div', { class: 'alert-dates', role: 'group', 'aria-label': t('alert.month.dates') },
            Array.from({ length: 31 }, (_, i) => i + 1).map((d) => {
              const on = form.monthDates.has(d);
              return h('button', {
                type: 'button', class: `alert-date-cell${on ? ' active' : ''}`, 'aria-pressed': String(on), dataset: { fk: `alert-date-cell:${d}` },
                onclick: () => { if (!form.monthDates.delete(d)) form.monthDates.add(d); drawRepeat(); drawPreview(); },
              }, String(d));
            })),
          h('p', { class: 'hint' }, t('alert.month.datesHint')));
        }
      }
      // tot en met
      const untilOn = h('input', { type: 'checkbox', checked: form.untilOn, dataset: { fk: 'alert-until-on' } });
      const until = field({ type: 'date', value: form.until || form.date, min: form.date, max: '2200-12-31', 'aria-label': t('alert.until'), disabled: !form.untilOn, dataset: { fk: 'alert-until' } });
      untilOn.addEventListener('change', () => { form.untilOn = untilOn.checked; if (form.untilOn && !form.until) form.until = until.value; drawRepeat(); drawPreview(); });
      until.addEventListener('change', () => { form.until = until.value; drawPreview(); });
      repeatBox.append(h('div', { class: 'alert-until-row' }, h('label', { class: 'check-row' }, untilOn, t('alert.untilOn')), until));
    }

    // ---------- vooraankondiging ----------
    const advance = h('select', { class: 'field', 'aria-label': t('alert.advance'), dataset: { fk: 'alert-advance' } },
      h('option', { value: '0' }, t('alert.advanceNone')),
      [...new Set([...ALERT_ADVANCE_PRESETS, ...(form.advance > 0 ? [form.advance] : [])])].sort((a, b) => a - b)
        .map((m) => h('option', { value: String(m) }, t('alert.advanceBefore', { time: durationText(m, lang) }))));
    advance.value = String(form.advance || 0);
    advance.addEventListener('change', () => { form.advance = Number(advance.value); drawPreview(); });

    // ---------- labels (alleen je eigen: een herinnering is privé) ----------
    const ownLabels = [...store.view.labels.values()].filter((l) => !isForeignLabel(l, store.userId))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    const labelBox = h('div', { class: 'alert-labels', role: 'group', 'aria-label': t('alert.labels') });
    const drawLabels = () => labelBox.replaceChildren(...ownLabels.map((l) => {
      const on = form.labels.has(l.id);
      return h('button', {
        type: 'button', class: `alert-chip alert-label-chip${on ? ' active' : ''}`, 'aria-pressed': String(on), dataset: { fk: `alert-label:${l.id}` },
        onclick: () => { if (!form.labels.delete(l.id)) form.labels.add(l.id); drawLabels(); },
      }, h('span', { class: `note-tag-hash ${colorClass(l.color)}`, 'aria-hidden': 'true' }, '#'), l.name);
    }));
    drawLabels();
    // een label dat er niet meer is (of van een ander) gaat niet mee terug naar de server
    for (const id of [...form.labels]) if (!ownLabels.some((l) => l.id === id)) form.labels.delete(id);

    // ---------- wat er gaat gebeuren ----------
    const preview = h('div', { class: 'alert-preview', role: 'status', 'aria-live': 'polite', dataset: { fk: 'alert-preview' } });
    const error = h('p', { class: 'hint hint-bad alert-error', role: 'alert', hidden: true });
    function drawPreview() {
      error.hidden = true;
      const now = nowFloating();
      const v = valueOf({ ...form, title: form.title || '-' }, now, false); // de titel doet voor het voorbeeld niet mee
      if ('error' in v) { preview.replaceChildren(h('p', { class: 'hint hint-bad' }, ERROR_TEXT[v.error]())); return; }
      const alert = { ...v.value, skip_until: timingChanged(form, existing) ? null : existing?.skip_until ?? null };
      const times = alertTimes(alert, now, FAR, 3);
      const today = now.slice(0, 10);
      preview.replaceChildren(
        h('p', { class: 'alert-preview-rule' }, icon(alert.repeat ? 'repeat' : 'alarm'), describeRepeat(alert, lang),
          alert.until && ` · ${t('alert.untilShort', { date: formatDate(alert.until, today) })}`),
        times.length > 0
          ? h('ul', { class: 'alert-preview-times', 'aria-label': t('alert.nextTimes') }, times.map((at) => h('li', {}, whenText(at, today),
            alert.advance && h('span', { class: 'alert-preview-advance' }, ` · ${t('alert.advanceAt', { time: whenText(alertAdvanceAt(at, alert.advance), today) })}`))))
          : h('p', { class: 'hint hint-bad' }, ERROR_TEXT[alert.repeat ? 'noNext' : 'past']()));
    }

    // ---------- bewaren ----------
    async function save(e) {
      e?.preventDefault();
      const strict = timingChanged(form, existing);
      const v = valueOf(form, nowFloating(), strict);
      if ('error' in v) {
        error.textContent = ERROR_TEXT[v.error]();
        error.hidden = false;
        (v.error === 'title' ? title : v.error.startsWith('until') ? repeatBox.querySelector('[data-fk="alert-until"]') : date)?.focus();
        return;
      }
      const value = v.value;
      if (!existing) {
        const id = await actions.addAlert(value);
        toast(t('alert.saved', { when: whenText(v.next, nowFloating().slice(0, 10)) }));
        finish(id);
        return;
      }
      const changes = {};
      for (const key of ['title', 'description', 'at', 'until', 'advance']) if ((value[key] ?? null) !== (existing[key] ?? null)) changes[key] = value[key];
      if (JSON.stringify(value.repeat) !== JSON.stringify(existing.repeat ?? null)) changes.repeat = value.repeat;
      const labels = [...value.labels].sort();
      if (JSON.stringify(labels) !== JSON.stringify([...(existing.labels ?? [])].sort())) changes.labels = value.labels;
      if (strict) {
        // een ander tijdstip of een andere herhaling: opnieuw beginnen (niet meer overgeslagen, niet meer afgerond)
        if (existing.skip_until) changes.skip_until = null;
        if (existing.done_at) changes.done_at = null;
      }
      if (Object.keys(changes).length > 0) {
        await actions.updateAlert(existing.id, changes);
        toast(v.next && strict ? t('alert.saved', { when: whenText(v.next, nowFloating().slice(0, 10)) }) : t('alert.updated'));
      }
      finish(existing.id);
    }

    async function remove() {
      const ok = await confirmDialog({ title: t('alert.deleteTitle'), text: t('alert.deleteText'), okText: t('common.delete') });
      if (!ok) return;
      await actions.deleteAlerts([existing.id]);
      toast(t('alert.deleted'));
      finish(null);
    }

    drawRepeat();
    drawPreview();
    if (!existing) requestAnimationFrame(() => title.focus());

    return h('form', { class: 'dialog-form alert-editor', onsubmit: save, dataset: { fk: 'alert-editor' } },
      h('h2', {}, existing ? t('alert.edit') : t('alert.new')),
      h('label', { class: 'field-label' }, t('alert.titleLabel'), title),
      h('label', { class: 'field-label' }, t('alert.descriptionLabel'), description),
      h('div', { class: 'field-label' }, t('alert.when'),
        h('div', { class: 'alert-when' }, date, time),
        quick),
      h('div', { class: 'field-label' }, t('alert.repeat'), freq, repeatBox),
      h('label', { class: 'field-label' }, t('alert.advance'), advance, h('span', { class: 'hint' }, t('alert.advanceHint'))),
      ownLabels.length > 0 && h('div', { class: 'field-label' }, t('alert.labels'), labelBox),
      preview,
      error,
      h('div', { class: 'dialog-buttons' },
        existing && h('button', { type: 'button', class: 'button button-danger alert-delete', dataset: { fk: 'alert-delete' }, onclick: remove }, icon('trash'), t('common.delete')),
        h('button', { type: 'button', class: 'button', onclick: () => finish(null) }, t('common.cancel')),
        h('button', { type: 'submit', class: 'button button-primary', dataset: { fk: 'alert-save' } }, t('common.save'))));
  }, { className: 'alert-editor-dialog' });
}
