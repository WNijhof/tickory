// Eigen pictogrammen als inline SVG (geen bestanden, geen lettertype). Elk pictogram is een lijntekening op een raster van
// 24 bij 24 in de kleur van de omringende tekst (currentColor). De pictogrammen zijn decoratief: de knop of regel eromheen
// heeft de tekst voor schermlezers.

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Per pictogram: de tekenopdrachten. `d` is een pad, `dot` een gevuld bolletje [x, y, straal], `rect` een rechthoek [x, y, b, h, r]. */
const SHAPES = {
  plus: [{ d: 'M12 5v14M5 12h14' }],
  arrowUp: [{ d: 'M12 19V5M6 11l6-6 6 6' }],
  arrowDown: [{ d: 'M12 5v14M6 13l6 6 6-6' }],
  history: [{ d: 'M3.5 12a8.5 8.5 0 1 0 2.5-6' }, { d: 'M3 4v4h4M12 8v4l3 2' }],
  eye: [{ d: 'M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z' }, { dot: [12, 12, 2.6] }],
  clock: [{ d: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z' }],
  mic: [{ d: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6' }],
  smile: [{ d: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM8 14.5s1.5 2 4 2 4-2 4-2' }, { dot: [9, 9.5, 1.2] }, { dot: [15, 9.5, 1.2] }],
  chevronLeft: [{ d: 'M15 6l-6 6 6 6' }],
  chevronRight: [{ d: 'M9 6l6 6-6 6' }],
  chevronLeft: [{ d: 'M15 6l-6 6 6 6' }],
  user: [{ dot: [12, 8, 3.6], stroke: true }, { d: 'M4.5 20a7.5 7.5 0 0 1 15 0' }],
  globe: [{ dot: [12, 12, 9], stroke: true }, { d: 'M3 12h18M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3z' }],
  download: [{ d: 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14' }],
  upload: [{ d: 'M12 15V4M7.5 8.5L12 4l4.5 4.5M5 19h14' }],
  logout: [{ d: 'M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9' }],
  chevronDown: [{ d: 'M6 9l6 6 6-6' }],
  check: [{ d: 'M5 12.5l4.5 4.5L19 7.5' }],
  close: [{ d: 'M6 6l12 12M18 6L6 18' }],
  // twee kolommen naast elkaar (core/split.js), en wisselen
  split: [{ rect: [3.5, 4.5, 17, 15, 2.2] }, { d: 'M12 4.5v15' }],
  link: [{ d: 'M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1' }],
  copy: [{ rect: [8.5, 8.5, 11.5, 11.5, 2] }, { d: 'M15.5 5.5V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v9A1.5 1.5 0 0 0 5 15.5h.5' }],
  swap: [{ d: 'M7 7h12M15 3.5L19 7l-4 3.5M17 17H5M9 13.5L5 17l4 3.5' }],
  menu: [{ d: 'M4 6h16M4 12h16M4 18h16' }],
  browse: [{ rect: [4, 4, 6.5, 6.5, 1.6] }, { rect: [13.5, 4, 6.5, 6.5, 1.6] }, { rect: [4, 13.5, 6.5, 6.5, 1.6] }, { rect: [13.5, 13.5, 6.5, 6.5, 1.6] }],
  more: [{ dot: [5, 12, 1.6] }, { dot: [12, 12, 1.6] }, { dot: [19, 12, 1.6] }],
  inbox: [{ d: 'M4 13l2.4-7h11.2L20 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-5z' }, { d: 'M4 13h4.6l1 2h4.8l1-2H20' }],
  today: [{ rect: [4, 5, 16, 15, 3] }, { d: 'M4 10h16M8 3v4M16 3v4' }, { dot: [12, 15, 1.7] }],
  upcoming: [{ rect: [4, 5, 16, 15, 3] }, { d: 'M4 10h16M8 3v4M16 3v4' }, { dot: [8.5, 14.5, 1.1] }, { dot: [12, 14.5, 1.1] }, { dot: [15.5, 14.5, 1.1] }, { dot: [8.5, 17.5, 1.1] }, { dot: [12, 17.5, 1.1] }],
  calendar: [{ rect: [4, 5, 16, 15, 3] }, { d: 'M4 10h16M8 3v4M16 3v4' }],
  paperclip: [{ d: 'M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8' }],
  comment: [{ d: 'M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6l-4.5 3.5V17H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z' }],
  subtasks: [{ d: 'M10 6h10M10 12h10M10 18h10' }, { dot: [5, 6, 1.4] }, { dot: [5, 12, 1.4] }, { dot: [5, 18, 1.4] }],
  pencil: [{ d: 'M4 20h4L19 9l-4-4L4 16v4z' }, { d: 'M13.5 6.5l4 4' }],
  trash: [{ d: 'M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12' }, { d: 'M10 11v5M14 11v5' }],
  users: [{ dot: [9, 8, 3], stroke: true }, { d: 'M3.5 19a5.5 5.5 0 0 1 11 0' }, { dot: [17, 9, 2.4], stroke: true }, { d: 'M15.5 14.2a5 5 0 0 1 5 4.8' }],
  star: [{ d: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.7l5.9-.8z' }],
  search: [{ dot: [11, 11, 6.5], stroke: true }, { d: 'M16 16l4.5 4.5' }],
  tag: [{ d: 'M3.5 12.6V5.2a1.7 1.7 0 0 1 1.7-1.7h7.4l8 8a1.7 1.7 0 0 1 0 2.4l-6.5 6.5a1.7 1.7 0 0 1-2.4 0z' }, { dot: [8.2, 8.2, 1.3] }],
  funnel: [{ d: 'M4 5h16l-6 7.2V19l-4 1.5v-8.3z' }],
  note: [{ d: 'M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z' }, { d: 'M14 3v5h5M8.5 12h7M8.5 15.5h7M8.5 8.5H11' }],
  palette: [{ d: 'M12 3.5a8.5 8.5 0 1 0 0 17c1.3 0 2-.9 2-1.9 0-.6-.3-1-.6-1.4-.3-.4-.5-.8-.5-1.3 0-1 .8-1.7 1.8-1.7h2.1A4.2 4.2 0 0 0 21 9.9C20.6 6.3 16.7 3.5 12 3.5z' }, { dot: [7.6, 11.6, 1.3] }, { dot: [10, 7.6, 1.3] }, { dot: [14.6, 7.6, 1.3] }],
  pin: [{ d: 'M9 4h6l-1 6 3 3.5H7L10 10 9 4z' }, { d: 'M12 13.5V20' }],
  sliders: [{ d: 'M4 7h8M18 7h2M4 17h2M12 17h8' }, { dot: [15, 7, 2.2] }, { dot: [9, 17, 2.2] }],
  help: [{ dot: [12, 12, 9], stroke: true }, { d: 'M9.6 9.6a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.2.9-1.2 1.7M12 16.8h.01' }],
  archive: [{ rect: [3, 4, 18, 4, 1] }, { d: 'M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8M10 12h4' }],
  repeat: [{ d: 'M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4' }],
  keyboard: [{ rect: [2.5, 6, 19, 12, 2.5] }, { d: 'M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M7.5 14h9' }],
  list: [{ d: 'M10 6h10M10 12h10M10 18h10' }, { dot: [5, 6, 1.4] }, { dot: [5, 12, 1.4] }, { dot: [5, 18, 1.4] }],
  board: [{ rect: [3, 4, 5, 16, 1.4] }, { rect: [9.5, 4, 5, 10, 1.4] }, { rect: [16, 4, 5, 13, 1.4] }],
  move: [{ d: 'M5 12h13M13 6.5l5.5 5.5-5.5 5.5' }],
  flag: [{ d: 'M5 21V4M5 4h11l-2 4 2 4H5' }],
  sun: [{ dot: [12, 12, 4, ], stroke: true }, { d: 'M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8' }],
  sofa: [{ d: 'M5 11V8a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3M3 13a2 2 0 0 1 4 0v2h10v-2a2 2 0 0 1 4 0v5H3zM6 18v2M18 18v2' }],
  nextWeek: [{ rect: [4, 5, 16, 15, 3] }, { d: 'M4 10h16M8 3v4M16 3v4M9 15h6M13 13l2 2-2 2' }],
  ban: [{ dot: [12, 12, 8.5], stroke: true }, { d: 'M6 6l12 12' }],
  undo: [{ d: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3' }],
  selectAll: [{ rect: [3.5, 3.5, 17, 17, 3] }, { d: 'M8 12.5l3 3 5-6' }],
  completed: [{ dot: [12, 12, 9], stroke: true }, { d: 'M8 12.5l3 3 5-6' }],
  chart: [{ d: 'M4 20h16' }, { d: 'M7 16.5v-5M12 16.5V6.5M17 16.5v-8' }],
  template: [{ rect: [9, 9, 11, 11, 2] }, { d: 'M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3' }],
  settings: [{ d: 'M4 7h9M17 7h3M4 17h3M11 17h9' }, { dot: [15, 7, 2], stroke: true }, { dot: [9, 17, 2], stroke: true }],
  bell: [{ d: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z' }, { d: 'M10 20.5a2.2 2.2 0 0 0 4 0' }],
  // een wekker: het onderdeel Herinneringen (ui/alerts.js)
  alarm: [{ dot: [12, 13, 7.5], stroke: true }, { d: 'M12 9.5v3.8l2.4 1.6M3.8 6.2l3.2-2.7M20.2 6.2L17 3.5M7.2 19.4l-1.7 2.1M16.8 19.4l1.7 2.1' }],
};

const cache = new Map();

function build(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', `icon icon-${name}`);
  for (const shape of SHAPES[name] ?? []) {
    let el;
    if (shape.d) {
      el = document.createElementNS(SVG_NS, 'path');
      el.setAttribute('d', shape.d);
    } else if (shape.rect) {
      const [x, y, w, h, r] = shape.rect;
      el = document.createElementNS(SVG_NS, 'rect');
      for (const [k, v] of Object.entries({ x, y, width: w, height: h, rx: r })) el.setAttribute(k, String(v));
    } else if (shape.dot) {
      const [cx, cy, r] = shape.dot;
      el = document.createElementNS(SVG_NS, 'circle');
      for (const [k, v] of Object.entries({ cx, cy, r })) el.setAttribute(k, String(v));
      if (!shape.stroke) el.setAttribute('class', 'icon-fill');
    }
    svg.append(el);
  }
  return svg;
}

/** Een nieuw pictogram met deze naam (zie SHAPES); een onbekende naam geeft een leeg pictogram. */
export function icon(name) {
  if (!cache.has(name)) cache.set(name, build(name));
  return cache.get(name).cloneNode(true);
}

/** De namen van alle pictogrammen (voor de test). */
export const ICON_NAMES = Object.keys(SHAPES);

/** De tekening bij een lege lijst: een kaartje met drie regels, waarvan er twee zijn afgevinkt. Decoratief. */
export function emptyArt() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 120 96');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'empty-art');
  const add = (tag, attrs) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    svg.append(el);
  };
  add('rect', { x: 18, y: 10, width: 84, height: 76, rx: 12, class: 'art-card' });
  for (const [i, y] of [28, 48, 68].entries()) {
    add('circle', { cx: 36, cy: y, r: 7, class: i < 2 ? 'art-done' : 'art-open' });
    if (i < 2) add('path', { d: `M32.5 ${y}l2.5 2.6 4.8-5.2`, class: 'art-tick' });
    add('rect', { x: 50, y: y - 3, width: i === 0 ? 40 : i === 1 ? 30 : 36, height: 6, rx: 3, class: 'art-line' });
  }
  return svg;
}
