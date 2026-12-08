// De pop-up van losse herinneringen (zoals de pop-up in de Android-app): de nieuwste melding bovenaan ("1 van 2"), Sluiten en Sluimeren
// als grote knoppen, Meer met Openen in Tickory, Volgende overslaan, Afronden en Verwijderen (na een vraag). Een kort geluid als er een
// melding bij komt. Praat alleen via window.TickoryAlert (alert-preload.cjs).
(async () => {
  const api = window.TickoryAlert;
  const $ = (id) => document.getElementById(id);
  let texts = {};
  let items = [];
  let snooze = { standard: 10, others: [] };
  let seq = -1;
  let busy = false;
  let confirmAction = null;
  const t = (key, vars = {}) => String(texts[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
  const current = () => items[0] ?? null;

  // ---------- geluid: drie korte tonen (Web Audio, geen bestand nodig) ----------
  let audio = null;
  function chime() {
    try {
      audio = audio ?? new AudioContext();
      const start = audio.currentTime + 0.05;
      [[880, 0], [1175, 0.22], [1568, 0.44]].forEach(([freq, offset]) => {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, start + offset);
        gain.gain.exponentialRampToValueAtTime(0.35, start + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.5);
        osc.connect(gain).connect(audio.destination);
        osc.start(start + offset);
        osc.stop(start + offset + 0.55);
      });
    } catch {
      // geluid is een extraatje
    }
  }

  // ---------- tekenen ----------
  const show = (id, text) => {
    $(id).textContent = text ?? '';
    $(id).hidden = !text;
  };
  function status(text, error = false) {
    $('alert-status').textContent = text ?? '';
    $('alert-status').classList.toggle('error', Boolean(error));
    fit();
  }
  function panel(which) {
    // één ding tegelijk: de knoppen, Sluimeren, het menu Meer of een vraag
    $('alert-actions').hidden = which !== 'actions';
    $('alert-snooze-panel').hidden = which !== 'snooze';
    $('alert-menu').hidden = which !== 'menu';
    $('alert-confirm').hidden = which !== 'confirm';
    $('alert-more').setAttribute('aria-expanded', String(which === 'menu'));
    if (which === 'snooze') $('snooze-default').focus();
    fit();
  }
  function render() {
    const item = current();
    if (!item) return;
    show('alert-header', item.header);
    $('alert-counter').hidden = items.length < 2;
    $('alert-counter').textContent = t('alertCounter', { i: 1, n: items.length });
    $('alert-title').textContent = item.title;
    document.title = item.title;
    show('alert-when', item.when);
    show('alert-description', item.description);
    $('alert-description').scrollTop = 0;
    show('alert-repeat', item.repeat);
    show('alert-next', item.next);
    show('alert-labels', item.labels);
    $('alert-more').hidden = !item.exists;
    $('menu-skip').hidden = !item.canSkip;
    $('menu-complete').hidden = !item.canComplete;
    status(item.exists || item.test ? '' : t('alertGone'));
    panel('actions');
  }
  /** Het venster zo hoog als de kaart (het hoofdproces houdt het binnen het scherm). */
  function fit() {
    requestAnimationFrame(() => {
      const card = $('card');
      const old = card.style.minHeight;
      card.style.minHeight = '0';
      const height = Math.ceil(card.getBoundingClientRect().height);
      card.style.minHeight = old;
      api.resize(height);
    });
  }
  function accept(data) {
    if (!data || typeof data.seq !== 'number' || data.seq <= seq) return;
    const before = current()?.key;
    seq = data.seq;
    items = Array.isArray(data.items) ? data.items : [];
    if (data.fresh) chime();
    if (items.length === 0) return;
    // dezelfde melding bovenaan (een herinnering is alleen bijgewerkt): wat je aan het doen was (Sluimeren, een vraag) blijft staan
    if (items[0].key === before && !data.fresh) {
      const open = ['alert-snooze-panel', 'alert-menu', 'alert-confirm'].find((id) => !$(id).hidden);
      const status = $('alert-status').textContent;
      render();
      if (open) panel({ 'alert-snooze-panel': 'snooze', 'alert-menu': 'menu', 'alert-confirm': 'confirm' }[open]);
      if (status) $('alert-status').textContent = status;
      return;
    }
    confirmAction = null;
    render();
  }

  // ---------- knoppen ----------
  async function act(action, extra = {}) {
    const item = current();
    if (!item || busy) return;
    busy = true;
    for (const b of document.querySelectorAll('button')) b.disabled = true;
    if (!['dismiss', 'snooze', 'open'].includes(action)) status(t('alertWorking'));
    let res;
    try {
      res = await api.act(action, item.key, extra);
    } catch {
      res = { ok: false };
    }
    busy = false;
    for (const b of document.querySelectorAll('button')) b.disabled = false;
    if (!res?.ok) {
      // de pop-up blijft, met de reden
      panel(action === 'snooze' ? 'snooze' : 'actions');
      status(res?.error ?? t('alertFailed'), true);
    }
    // gelukt: het hoofdproces stuurt de volgende melding, of sluit het venster
  }
  function ask(question, okLabel, action) {
    confirmAction = action;
    $('confirm-text').textContent = question;
    $('confirm-ok').textContent = okLabel;
    panel('confirm');
    $('confirm-cancel').focus();
  }

  const data = await api.load();
  texts = data.texts ?? {};
  snooze = data.snooze ?? snooze;
  document.documentElement.lang = data.lang ?? 'nl';
  if (data.accent && data.accent !== 'teal') document.documentElement.dataset.accent = data.accent;
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  for (const el of document.querySelectorAll('[data-t-label]')) {
    el.setAttribute('aria-label', t(el.dataset.tLabel));
    el.title = t(el.dataset.tLabel);
  }
  $('snooze-default').textContent = t('alertSnoozeDefault', { duration: snooze.standardText ?? '' });
  $('snooze-default').addEventListener('click', () => act('snooze', { minutes: snooze.standard }));
  for (const choice of snooze.others ?? []) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = choice.text;
    b.dataset.minutes = String(choice.minutes);
    b.addEventListener('click', () => act('snooze', { minutes: choice.minutes }));
    $('snooze-grid').append(b);
  }
  $('alert-dismiss').addEventListener('click', () => act('dismiss'));
  $('alert-snooze').addEventListener('click', () => {
    // een eigen tijd: standaard over de gewone sluimertijd, in de klok van deze pc
    const d = new Date(Date.now() + snooze.standard * 60_000);
    const pad = (n) => String(n).padStart(2, '0');
    $('snooze-at').value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    status('');
    panel('snooze');
  });
  $('snooze-back').addEventListener('click', () => { status(''); panel('actions'); });
  $('snooze-at-go').addEventListener('click', () => {
    const at = new Date($('snooze-at').value).getTime(); // datetime-local: de klok van deze pc
    if (!Number.isFinite(at) || at <= Date.now()) {
      status(t('alertTimePast'), true);
      return;
    }
    act('snooze', { at });
  });
  $('alert-more').addEventListener('click', () => panel($('alert-menu').hidden ? 'menu' : 'actions'));
  $('menu-open').addEventListener('click', () => act('open'));
  $('menu-skip').addEventListener('click', () => ask(t('alertSkipConfirm', { when: current()?.skipWhen ?? '' }), t('alertSkip'), 'skip'));
  $('menu-complete').addEventListener('click', () => ask(t('alertCompleteConfirm'), t('alertComplete'), 'complete'));
  $('menu-delete').addEventListener('click', () => ask(t('alertDeleteConfirm'), t('alertDelete'), 'delete'));
  $('confirm-cancel').addEventListener('click', () => { confirmAction = null; panel('actions'); });
  $('confirm-ok').addEventListener('click', () => {
    const action = confirmAction;
    confirmAction = null;
    if (action) act(action);
  });
  document.addEventListener('keydown', (e) => {
    // Escape: terug naar de knoppen (de melding zelf blijft staan tot je kiest)
    if (e.key === 'Escape') {
      confirmAction = null;
      status('');
      panel('actions');
    }
  });
  accept(data);
  api.onUpdate(accept);
})();
