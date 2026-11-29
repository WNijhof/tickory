// Kleine hulpmiddelen voor de interface. Tekst van de gebruiker gaat altijd als tekst het document in
// (nooit als HTML), zodat een taaknaam nooit code kan uitvoeren.

import { toastMs } from '../core/toastTime.js';
import { t } from '../core/i18n.js';
import { icon } from './icons.js';

/** Een knop met alleen een pictogram. `label` is de tekst voor schermlezers en de tooltip. */
export function iconButton({ name, label, onclick, className = '', props = {} }) {
  return h('button', { class: `icon-button ${className}`.trim(), type: 'button', 'aria-label': label, title: label, onclick, ...props }, icon(name));
}

/**
 * Maakt een element. Eigenschappen die met "on" beginnen zijn gebeurtenissen; `class` en `dataset` spreken voor zich.
 * @param {string} tag
 * @param {Record<string, unknown>} [props]
 * @param {...(Node | string | null | undefined | false | (Node | string | null | undefined | false)[])} children
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== 'list' && key !== 'form') el[key] = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child !== null && child !== undefined && child !== false) el.append(child);
  }
  return el;
}

export function replace(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
}

/** Hoe lang een melding blijft staan (Instellingen › Algemeen); 0 = tot je hem wegklikt. Zie core/toastTime.js. */
let toastSeconds = 6;
export function setToastSeconds(seconds) {
  toastSeconds = seconds;
}

/**
 * Een melding onderin beeld, optioneel met een knop (bijvoorbeeld "Ongedaan maken"). `timeout`: alleen als de melding zelf iets
 * anders nodig heeft dan de keuze van de gebruiker (een fout langer, een korte status korter, 0 = blijft altijd staan).
 *
 * Er staat er altijd hooguit één, zoals bij Todoist: een nieuwe melding vervangt de vorige, zodat een reeks afgevinkte taken
 * het scherm niet vol stapelt. De timer en `close()` van een vervangen melding doen daarna niets meer.
 */
export function toast(message, { action = null, timeout = null, kind = 'info' } = {}) {
  const host = document.getElementById('toasts');
  const ms = toastMs(timeout, toastSeconds);
  const close = () => el.remove();
  const el = h('div', { class: `toast toast-${kind}`, role: 'status' },
    h('span', { class: 'toast-text' }, message),
    action && h('button', { class: 'toast-action', type: 'button', onclick: () => { close(); action.run(); } }, action.label),
    h('button', { class: 'toast-close', type: 'button', 'aria-label': t('common.close'), onclick: close }, '×'),
  );
  host.replaceChildren(el);
  if (ms) setTimeout(close, ms);
  return close;
}

/**
 * Opent een dialoogvenster en geeft de uitkomst terug zodra het sluit. Het venster wordt daarna opgeruimd.
 * `build(finish, dialog)` geeft de inhoud; `finish(waarde)` sluit het venster.
 *
 * Met `dismissable: false` is het venster alleen via `finish` te sluiten. Escape tegenhouden is daarvoor niet genoeg:
 * een browser laat dat alleen toe na een handeling van de gebruiker, en op een net geopende pagina is die er nog niet.
 * Sluit het venster toch, dan openen we het meteen opnieuw (met de ingevulde velden intact).
 */
/** Waar het eerstvolgende venster komt in plaats van in een eigen <dialog> (zie embedNextDialog). */
let embedTarget = null;

/**
 * Het eerstvolgende openDialog() komt in `host` te staan in plaats van in een eigen venster: zo toont het instellingenscherm op
 * een breed scherm (twee kolommen, zoals Todoist) de bestaande onderdelen rechts in beeld. Alleen dat ene venster: wat het zelf
 * weer opent (een bevestiging) is gewoon een venster. Een vorig onderdeel in hetzelfde vak wordt eerst netjes afgesloten.
 * @param {HTMLElement | null} host null = weer gewoon een venster
 */
export function embedNextDialog(host) {
  embedTarget = host;
}

/** Sluit het onderdeel dat nu in `host` staat (bij het sluiten van het instellingenscherm). */
export function closeEmbedded(host) {
  host?.__embeddedFinish?.(null);
}

export function openDialog(build, { wide = false, dismissable = true, onClose = () => {}, className = '' } = {}) {
  if (embedTarget) {
    const host = embedTarget;
    embedTarget = null;
    return new Promise((resolve) => {
      let done = false;
      const box = h('div', { class: `dialog-embedded${className ? ` ${className}` : ''}` });
      const finish = (value) => {
        if (done) return;
        done = true;
        if (host.__embeddedFinish === finish) host.__embeddedFinish = null;
        // net als bij een venster: wie op 'close' wacht (de editor van een notitie bewaart en ruimt dan op), hoort het
        box.dispatchEvent(new Event('close'));
        onClose();
        box.remove();
        resolve(value);
      };
      box.close = () => finish(null); // wat een venster ook kan
      host.__embeddedFinish?.(null);
      host.__embeddedFinish = finish;
      box.append(build(finish, box));
      host.replaceChildren(box);
    });
  }
  return new Promise((resolve) => {
    let outcome = null;
    let finished = false;
    const dialog = h('dialog', { class: `dialog${wide ? ' dialog-wide' : ''}${className ? ` ${className}` : ''}` });
    const finish = (value) => {
      outcome = value;
      finished = true;
      dialog.close();
    };
    if (!dismissable) dialog.addEventListener('cancel', (e) => e.preventDefault());
    dialog.append(build(finish, dialog));
    dialog.addEventListener('close', () => {
      if (!dismissable && !finished) {
        dialog.showModal();
        return;
      }
      onClose();
      dialog.remove();
      resolve(outcome);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** Vraagt om één regel tekst. Geeft de tekst terug, of null bij annuleren. */
export function promptDialog({ title, label, value = '', okText = t('common.save'), placeholder = '', type = 'text', hint = '' }) {
  return openDialog((finish) => {
    const input = h('input', { type, value, placeholder, required: true, class: 'field', 'aria-label': label, autocomplete: 'off' });
    return h('form', {
      class: 'dialog-form',
      onsubmit: (e) => {
        e.preventDefault();
        const text = input.value.trim();
        if (text) finish(text);
      },
    },
    h('h2', {}, title),
    h('label', { class: 'field-label' }, label, input),
    hint && h('p', { class: 'hint' }, hint),
    h('div', { class: 'dialog-buttons' },
      h('button', { type: 'button', class: 'button', onclick: () => finish(null) }, t('common.cancel')),
      h('button', { type: 'submit', class: 'button button-primary' }, okText),
    ));
  });
}

/** Vraagt om bevestiging. Geeft true of false terug. */
export function confirmDialog({ title, text, okText = t('common.delete'), danger = true }) {
  return openDialog((finish) =>
    h('div', { class: 'dialog-form' },
      h('h2', {}, title),
      h('p', {}, text),
      h('div', { class: 'dialog-buttons' },
        h('button', { type: 'button', class: 'button', onclick: () => finish(false) }, t('common.cancel')),
        h('button', { type: 'button', class: `button ${danger ? 'button-danger' : 'button-primary'}`, onclick: () => finish(true) }, okText),
      ),
    )).then(Boolean);
}

/** Keuzemenu als dialoog: een lijst knoppen. Geeft de gekozen waarde terug, of null. */
export function menuDialog({ title, items }) {
  return openDialog((finish) =>
    h('div', { class: 'dialog-form' },
      h('h2', {}, title),
      h('div', { class: 'menu' }, items.map((item) =>
        h('button', { type: 'button', class: `menu-item ${item.danger ? 'menu-danger' : ''}`, onclick: () => finish(item.value) }, item.label))),
      h('div', { class: 'dialog-buttons' }, h('button', { type: 'button', class: 'button', onclick: () => finish(null) }, t('common.close'))),
    ));
}
