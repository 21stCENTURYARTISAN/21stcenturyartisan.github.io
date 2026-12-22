// 21st Century Artisan · GUR site - single-page; minimal JS.

document.addEventListener('DOMContentLoaded', () => {
  // Smooth-scroll anchor behaviour is handled by `html { scroll-behavior: smooth }`.
  initLightbox();
  initTourTabs();
  initSynthLoad();
  initSynthFullscreen();
  initCountdown();
  initMailChooser();
});

/* ─── Dialog focus trap ──────────────────────────────────────
   Both overlays are aria-modal, so Tab must cycle inside them instead of
   walking into the page behind (WCAG 2.4.3). */
function trapFocus(dialog, e) {
  if (e.key !== 'Tab' || dialog.hidden) return;
  const items = Array.from(dialog.querySelectorAll(
    'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'))
    .filter(el => !el.closest('[hidden]') && el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
    e.preventDefault(); last.focus();
  } else if (!e.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
    e.preventDefault(); first.focus();
  }
}

/* ─── Mail chooser ───────────────────────────────────────────
   The OS "how do you want to open this?" picker can't be made to route
   Gmail to a compose window from a web page, and a bare mailto: does
   nothing when no mail handler is registered. So we own the picker: any
   [data-mail-email] link opens this in-page dialog, and each option routes
   to a guaranteed-working target - Gmail / Outlook web compose (pre-filled),
   the default mail app via mailto:, or copy-to-clipboard. The link's href
   stays a Gmail compose URL as the no-JS fallback. */
function initMailChooser() {
  const modal = document.getElementById('mailChooser');
  const triggers = document.querySelectorAll('[data-mail-email]');
  if (!modal || !triggers.length) return;

  const toEl      = document.getElementById('mcTo');
  const optGmail  = modal.querySelector('[data-mc="gmail"]');
  const optOutlook= modal.querySelector('[data-mc="outlook"]');
  const optDefault= modal.querySelector('[data-mc="default"]');
  const optCopy   = modal.querySelector('[data-mc="copy"]');
  const closeBtn  = modal.querySelector('.mc-close');

  let lastTrigger = null;
  let copyTimer = null;
  // Label text lives in data-label so js/i18n.js can translate it.
  const copyLabel = () => optCopy.dataset.label || 'Copy email address';
  const enc = s => encodeURIComponent(s || '');

  function open(email, subject, body, trigger) {
    lastTrigger = trigger || null;
    toEl.textContent = email;

    const to = encodeURIComponent(email), su = enc(subject), bd = enc(body);
    optGmail.href   = `https://mail.google.com/mail/?view=cm&fs=1&to=${to}&su=${su}&body=${bd}`;
    optOutlook.href = `https://outlook.live.com/mail/0/deeplink/compose?to=${to}&subject=${su}&body=${bd}`;

    let mt = `mailto:${email}`;
    const q = [];
    if (subject) q.push('subject=' + su);
    if (body)    q.push('body=' + bd);
    if (q.length) mt += '?' + q.join('&');
    optDefault.href = mt;

    optCopy.dataset.email = email;
    optCopy.textContent = copyLabel();
    optCopy.classList.remove('is-copied');

    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    closeBtn.focus({ preventScroll: true });
  }

  function close() {
    if (modal.hidden) return;
    modal.hidden = true;
    document.body.style.overflow = '';
    lastTrigger?.focus({ preventScroll: true });
  }

  triggers.forEach(t => {
    t.addEventListener('click', e => {
      e.preventDefault();
      open(t.getAttribute('data-mail-email'),
           t.getAttribute('data-mail-subject'),
           t.getAttribute('data-mail-body'),
           t);
    });
  });

  // Gmail/Outlook open a new tab, default app navigates via mailto: - close after.
  [optGmail, optOutlook, optDefault].forEach(o =>
    o.addEventListener('click', () => setTimeout(close, 0)));

  optCopy.addEventListener('click', async () => {
    const email = optCopy.dataset.email;
    let ok = true;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(email);
      } else {
        const ta = document.createElement('textarea');
        ta.value = email;
        ta.setAttribute('readonly', '');
        ta.style.position = 'absolute';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
    } catch (err) { ok = false; }
    optCopy.textContent = ok ? (optCopy.dataset.copied || 'Copied!') : email;
    optCopy.classList.toggle('is-copied', ok);
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      optCopy.textContent = copyLabel();
      optCopy.classList.remove('is-copied');
    }, 1600);
  });

  closeBtn.addEventListener('click', close);
  modal.addEventListener('click', e => { if (e.target === modal) close(); });
  document.addEventListener('keydown', e => {
    if (modal.hidden) return;
    if (e.key === 'Escape') close();
    else trapFocus(modal, e);
  });
}

/* ─── Launch countdown ───────────────────────────────────────
   Ticks the DAYS:HRS:MIN:SEC digits once per second toward the
   data-launch ISO date on #countdown. When the target passes, the
   clock is swapped for the "it's live" message. Local-time based -
   the launch date is read as midnight in the visitor's own zone,
   which is what a "launching September 9" promise reads as to them. */
function initCountdown() {
  const root = document.getElementById('countdown');
  if (!root) return;

  const target = new Date(root.getAttribute('data-launch')).getTime();
  if (Number.isNaN(target)) return;

  const clock = document.getElementById('cdClock');
  const done  = document.getElementById('cdDone');
  const elDays = document.getElementById('cdDays');
  const elHrs  = document.getElementById('cdHours');
  const elMin  = document.getElementById('cdMins');
  const elSec  = document.getElementById('cdSecs');

  const pad = n => String(n).padStart(2, '0');

  let timer = null;
  function tick() {
    const diff = target - Date.now();
    if (diff <= 0) {
      // Launch reached - reveal the live message, retire the ticking clock.
      if (clock) clock.hidden = true;
      if (done)  done.hidden = false;
      root.classList.add('is-live');
      if (timer) clearInterval(timer);
      return;
    }
    const secs = Math.floor(diff / 1000);
    elDays.textContent = String(Math.floor(secs / 86400));
    elHrs.textContent  = pad(Math.floor((secs % 86400) / 3600));
    elMin.textContent  = pad(Math.floor((secs % 3600) / 60));
    elSec.textContent  = pad(secs % 60);
  }

  tick();
  timer = setInterval(tick, 1000);
}

/* ─── Browser-synth iframe fullscreen ────────────────────────
   The iframe carries allow="autoplay; fullscreen", so the AudioContext
   keeps running across the fullscreen transition. We request fullscreen on
   the iframe element itself so the synth fills the entire screen. */
function initSynthFullscreen() {
  const btn   = document.getElementById('synthFsBtn');
  const frame = document.getElementById('synthFrame');
  if (!btn || !frame) return;

  // Safari uses webkit-prefixed methods; iOS Safari only supports
  // webkitEnterFullscreen on <video>, not <iframe>, so we degrade to
  // window.open(frame.src) on platforms that can't fullscreen an iframe.
  const canFs =
    !!(frame.requestFullscreen || frame.webkitRequestFullscreen ||
       frame.mozRequestFullScreen || frame.msRequestFullscreen);

  btn.addEventListener('click', async () => {
    try {
      if (canFs) {
        const req = frame.requestFullscreen ||
                    frame.webkitRequestFullscreen ||
                    frame.mozRequestFullScreen ||
                    frame.msRequestFullscreen;
        await req.call(frame);
      } else {
        // iOS / older browsers: open the demo in a new tab so the user can
        // rotate to landscape and use the native browser chrome.
        window.open(frame.src, '_blank', 'noopener');
      }
    } catch (err) {
      // If fullscreen is blocked (e.g., user gesture lost), fall back to a new tab.
      window.open(frame.src, '_blank', 'noopener');
    }
  });
}

/* ─── Screenshot lightbox ────────────────────────────────────
   Each .shot figure has data-lightbox. Click / Enter / Space opens it;
   ← / → cycle within the shot's group (the closest [data-lb-group], so the
   teaser grid and each tour tab cycle separately); click stage or × closes.
   The caption is read when the lightbox opens, so it follows the language.
   A shot with data-tabs='[["VOICE","img.jpg"],...]' gets a tab strip above
   the image (an editor's pages); click a tab or press 1-9 to switch. */
function initLightbox() {
  const lb     = document.getElementById('lightbox');
  const lbImg  = document.getElementById('lbImg');
  const lbCap  = document.getElementById('lbCap');
  const lbTabs = document.getElementById('lbTabs');
  if (!lb || !lbImg || !lbCap) return;

  const all = Array.from(document.querySelectorAll('.shot[data-lightbox]'));
  if (!all.length) return;

  let group = [];
  let current = -1;
  let tabList = [];
  let baseAlt = '';

  // The clickable part of each tile is its image area, not the whole figure:
  // role="button" on the figure would hide the caption text from screen
  // readers (a button's children are presentational).
  const he = () => document.documentElement.lang === 'he';
  const triggerOf = el => el.querySelector('[data-lb-trigger]');
  function labelTriggers() {
    all.forEach(el => {
      const t = triggerOf(el);
      if (!t) return;
      const cap = el.querySelector('figcaption strong') || el.querySelector('figcaption');
      const name = cap ? cap.textContent.trim() : '';
      t.setAttribute('aria-label', (he() ? 'הגדלה: ' : 'Open larger view: ') + name);
    });
  }
  all.forEach(el => {
    const t = el.querySelector('.tour-img') || el.querySelector('img');
    if (!t) return;
    t.setAttribute('data-lb-trigger', '');
    t.setAttribute('role', 'button');
    t.tabIndex = 0;
  });
  labelTriggers();
  document.addEventListener('gur:langchange', labelTriggers);

  function selectTab(t) {
    if (!tabList.length || t < 0 || t >= tabList.length) return;
    lbImg.src = tabList[t][1];
    lbImg.alt = tabList.length > 1 ? baseAlt + ' - ' + tabList[t][0] : baseAlt;
    if (!lbTabs) return;
    Array.from(lbTabs.children).forEach((b, i) => {
      b.setAttribute('aria-selected', i === t ? 'true' : 'false');
      b.tabIndex = i === t ? 0 : -1;
    });
  }
  function buildTabs(el) {
    tabList = [];
    try { tabList = el.dataset.tabs ? JSON.parse(el.dataset.tabs) : []; } catch (_) { tabList = []; }
    if (!lbTabs) return;
    lbTabs.textContent = '';
    lbTabs.hidden = tabList.length < 2;
    tabList.forEach(([label], i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'lb-tab';
      b.setAttribute('role', 'tab');
      b.textContent = label;
      b.addEventListener('click', e => { e.stopPropagation(); selectTab(i); });
      lbTabs.appendChild(b);
    });
  }

  function captionOf(el) {
    const cap = el.querySelector('figcaption');
    if (!cap) return '';
    const h = cap.querySelector('strong'), p = cap.querySelector('span');
    if (h && p) return h.textContent.trim() + ' - ' + p.textContent.trim();
    return cap.textContent.trim();
  }
  function show(i) {
    current = ((i % group.length) + group.length) % group.length;
    const el  = group[current];
    const img = el.querySelector('img');
    lbImg.src = img.getAttribute('src');
    baseAlt = img.getAttribute('alt') || '';
    lbImg.alt = baseAlt;
    buildTabs(el);
    selectTab(0);
    lbCap.textContent = captionOf(el);
    lb.hidden = false;
    document.body.style.overflow = 'hidden';
    // Move focus into the dialog so Esc and arrow keys work without a mouse.
    lb.querySelector('.lb-close')?.focus({ preventScroll: true });
  }
  function open(el) {
    const g = el.closest('[data-lb-group]');
    group = g ? Array.from(g.querySelectorAll('.shot[data-lightbox]'))
              : all.filter(s => !s.closest('[data-lb-group]'));
    show(group.indexOf(el));
  }
  function close() {
    if (lb.hidden) return;
    lb.hidden = true;
    document.body.style.overflow = '';
    // Return focus to the shot the user opened, for keyboard users.
    const back = group[current];
    (back && triggerOf(back) || back)?.focus({ preventScroll: true });
    current = -1;
  }
  function next(d) { show(current + d); }

  all.forEach(el => {
    el.addEventListener('click', () => open(el));
    triggerOf(el)?.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(el); }
    });
  });

  lb.querySelector('.lb-close').addEventListener('click', close);
  lb.querySelector('.lb-prev').addEventListener('click', e => { e.stopPropagation(); next(-1); });
  lb.querySelector('.lb-next').addEventListener('click', e => { e.stopPropagation(); next( 1); });

  // Click backdrop or the stage figure to close; clicks on the image itself also close.
  lb.addEventListener('click', e => {
    if (e.target === lb || e.target.classList.contains('lb-stage') || e.target === lbImg) close();
  });

  document.addEventListener('keydown', e => {
    if (lb.hidden) return;
    if (e.key === 'Escape')      close();
    else if (e.key === 'ArrowLeft')  next(-1);
    else if (e.key === 'ArrowRight') next( 1);
    else if (/^[1-9]$/.test(e.key)) selectTab(Number(e.key) - 1);
    else trapFocus(lb, e);
  });
}

/* ─── Screen tour tabs ───────────────────────────────────────
   SEQUENCING / INSTRUMENTS / MIXER + EFFECTS. Arrow keys move between tabs. */
function initTourTabs() {
  const tabs = Array.from(document.querySelectorAll('.tour-tab'));
  if (!tabs.length) return;
  function select(tab, focus) {
    tabs.forEach(t => {
      const on = t === tab;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute('aria-controls'));
      if (panel) panel.hidden = !on;
    });
    if (focus) tab.focus();
  }
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(t, false));
    t.addEventListener('keydown', e => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const rtl = document.documentElement.dir === 'rtl';
        const step = (e.key === 'ArrowRight') !== rtl ? 1 : -1;
        select(tabs[(i + step + tabs.length) % tabs.length], true);
      }
    });
  });
  select(tabs.find(t => t.getAttribute('aria-selected') === 'true') || tabs[0], false);
}

/* ─── Browser demo: load on arrival ──────────────────────────
   The demo calls scrollIntoView() while it boots, and browsers pass that up to
   this page. With loading="lazy" it booted a few screens early and dragged
   visitors down to it. Waiting until it is mid-screen leaves nothing to scroll. */
function initSynthLoad() {
  const frame = document.getElementById('synthFrame');
  if (!frame || !frame.dataset.src) return;
  const load = () => { if (!frame.src) frame.src = frame.dataset.src; };
  const btn = document.getElementById('synthFsBtn');
  if (btn) btn.addEventListener('click', load);
  if (!('IntersectionObserver' in window)) { load(); return; }
  const io = new IntersectionObserver(es => {
    if (es.some(e => e.isIntersecting)) { io.disconnect(); load(); }
  }, { rootMargin: '-35% 0px' });
  io.observe(frame);
}
