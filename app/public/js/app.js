// SiteProof web app: home (start a scan), progress, access prompt, report.
// Routes: #/  ·  #/scan/<id>[/pm|qa|dev]. report.html?id=…&print=1 renders the print version for the PDF.
import { esc, api, fmtDate, hostOf, debounce, icon } from './util.js';
import {
  platformName, PASSWORD_HELP, BASIC_HELP, BYPASS_HELP, PLATFORM_GUIDES, scoreWord, errorTips,
} from './labels.js';
import { renderReport } from './report.js';

const main = document.getElementById('main');
const POLL_MS = 1500;
let pollTimer = null;
let routeToken = 0;

// ---------- lightbox ----------
const lightbox = document.getElementById('lightbox');
let lightboxTrigger = null;
function openLightbox(src, caption, trigger) {
  if (!lightbox) return;
  lightboxTrigger = trigger ?? null;
  lightbox.querySelector('img').src = src;
  lightbox.querySelector('img').alt = caption ? `Screenshot: ${caption}` : 'Screenshot';
  lightbox.querySelector('figcaption').textContent = caption ?? '';
  lightbox.showModal();
  lightbox.querySelector('[data-close]').focus();
}
if (lightbox) {
  lightbox.querySelector('[data-close]').addEventListener('click', () => lightbox.close());
  lightbox.addEventListener('click', (e) => { if (e.target === lightbox) lightbox.close(); });
  lightbox.addEventListener('close', () => { lightbox.querySelector('img').removeAttribute('src'); lightboxTrigger?.focus(); });
}

// ---------- helpers ----------
function stopPolling() { clearTimeout(pollTimer); pollTimer = null; }
function focusHeading() {
  const h = main.querySelector('h1');
  if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: false }); }
}
function setTitle(t) { document.title = t ? `${t} · SiteProof` : 'SiteProof · website QA check'; }

async function startScan(body) {
  const { id } = await api('/api/scans', { method: 'POST', body });
  location.hash = `#/scan/${id}`;
}

/** "Saved: Site password ending …ab [Remove]" for a site address. Never shows the secret. */
async function renderSaved(slot, url, { onChange } = {}) {
  if (!slot) return;
  if (!url) { slot.innerHTML = ''; return; }
  let data;
  try { data = await api(`/api/access?url=${encodeURIComponent(url)}`); } catch { slot.innerHTML = ''; return; }
  if (!data.saved?.length) { slot.innerHTML = ''; return; }
  slot.innerHTML = `<div class="saved"><p>${icon('lock', 18)} Saved on this browser for <b>${esc(data.host)}</b>:
    ${data.saved.map((s) => `${esc(s.kind)} (${esc(s.hint)})`).join(', ')}</p>
    <button type="button" class="btn small" data-remove>Remove<span class="sr-only"> the saved password for ${esc(data.host)}</span></button></div>`;
  slot.querySelector('[data-remove]').addEventListener('click', async () => {
    await api(`/api/access?url=${encodeURIComponent(url)}`, { method: 'DELETE' }).catch(() => {});
    slot.innerHTML = `<p class="saved-msg" role="status">Removed the saved password for ${esc(data.host)}.</p>`;
    onChange?.();
  });
}

function forgetAllButton(statusEl) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn small';
  b.textContent = 'Forget all saved passwords';
  b.addEventListener('click', async () => {
    try {
      const r = await api('/api/access?all=1', { method: 'DELETE' });
      statusEl.textContent = r.cleared ? `Forgot ${r.cleared} saved password${r.cleared === 1 ? '' : 's'} on this browser.` : 'No passwords were saved on this browser.';
      document.querySelectorAll('[data-slot="saved"]').forEach((s) => { s.innerHTML = ''; });
    } catch (e) { statusEl.textContent = e.message; }
  });
  return b;
}

/** The "Saved passwords" disclosure (home page and password prompt). */
function savedPasswordsHtml() {
  return `<details class="disclose saved-pw-d">
    <summary>Saved passwords</summary>
    <div class="disclose-body">
      <p class="muted">Passwords you choose to remember are kept in an encrypted cookie on this browser only. They never appear in reports or downloads.</p>
      <div class="btns" data-slot="forget"></div>
      <p class="muted" role="status" data-slot="forget-status"></p>
    </div>
  </details>`;
}
function bindSavedPasswords(root) {
  const slot = root.querySelector('[data-slot="forget"]');
  if (slot) slot.append(forgetAllButton(root.querySelector('[data-slot="forget-status"]')));
}

function scoreRing(score, sw) {
  if (typeof score !== 'number') return '<span class="score-ring idle" aria-hidden="true"><b>–</b></span>';
  return `<span class="score-ring tone-${sw?.tone ?? 'none'}" style="--p:${Math.max(0, Math.min(100, score))}" aria-hidden="true"><b>${score}</b></span>`;
}

// ---------- home ----------
const HOW = [
  { icon: 'link', title: 'Paste the address', text: 'Any website: live, staging or a store that isn’t launched yet.' },
  { icon: 'search', title: 'We run about 200 checks', text: 'SiteProof works out the platform, then checks security, SEO, speed, accessibility, content and the shop.' },
  { icon: 'report', title: 'Get a report you can share', text: 'Plain words for everyone, details for developers. Download it as a PDF.' },
];

async function renderHome() {
  setTitle('');
  main.innerHTML = `
  <section class="hero card" aria-labelledby="home-h">
    <h1 id="home-h">Check a website</h1>
    <p class="lead">Paste a website address. We’ll find out what it’s built on, run about 200 checks and give you a report anyone can read.</p>
    <form id="scan-form" novalidate>
      <label for="url" class="big-label">Website address</label>
      <div class="url-row">
        <input id="url" name="url" type="text" inputmode="url" autocomplete="url" spellcheck="false" autocapitalize="off" required
          placeholder="e.g. https://yourstore.com" aria-describedby="url-error url-hint">
        <button type="submit" class="btn primary big">Check site ${icon('arrow', 20)}</button>
      </div>
      <p id="url-error" class="error" role="alert"></p>
      <p id="url-hint" class="hint">${icon('lock', 18)}<span>Password-protected store or staging site? You’ll be asked for the password.</span></p>
      <div data-slot="saved" aria-live="polite"></div>
      <details class="more" id="more-options">
        <summary>More options</summary>
        <div class="more-body">
          <div class="field">
            <label for="pages">How many pages to check</label>
            <input id="pages" name="pages" type="number" min="1" max="25" value="10" inputmode="numeric" aria-describedby="pages-hint">
            <p id="pages-hint" class="field-hint">From 1 to 25. The home page is always included; more pages take longer.</p>
          </div>
          <div data-slot="speed">
            <div class="field check"><input id="lh" name="lh" type="checkbox" aria-describedby="lh-hint"><label for="lh">Also run a speed test</label></div>
            <p id="lh-hint" class="field-hint">Google’s Lighthouse test. Adds about a minute.</p>
          </div>
        </div>
      </details>
    </form>
  </section>
  <div class="home-grid">
    <section class="card pad" aria-labelledby="how-h">
      <h2 id="how-h" class="h-section">How it works</h2>
      <ol class="how-steps">
        ${HOW.map((s, i) => `<li><span class="how-icon">${icon(s.icon, 24)}<span class="n" aria-hidden="true">${i + 1}</span></span>
          <div><b>${esc(s.title)}</b><p>${esc(s.text)}</p></div></li>`).join('')}
      </ol>
    </section>
    <section class="card pad" aria-labelledby="plat-h">
      <h2 id="plat-h" class="h-section">What to have ready</h2>
      <p class="muted" style="margin:0 0 10px">Only the address is needed. Pick the platform to see what else helps.</p>
      <div class="chips" role="group" aria-label="Platforms">
        ${PLATFORM_GUIDES.map((p) => `<button type="button" class="chip" data-plat="${esc(p.key)}" aria-expanded="false" aria-controls="plat-panel">${esc(p.name)}</button>`).join('')}
      </div>
      <div id="plat-panel" class="plat-panel" hidden></div>
    </section>
  </div>
  <section class="card pad" aria-labelledby="recent-h">
    <h2 id="recent-h" class="h-section">Recent checks</h2>
    <div data-slot="recent"><p class="muted">Loading…</p></div>
  </section>
  <section class="card pad saved-pw">${savedPasswordsHtml()}</section>`;

  const form = main.querySelector('#scan-form');
  const urlEl = form.querySelector('#url');
  const errEl = form.querySelector('#url-error');
  const pagesEl = form.querySelector('#pages');
  const savedSlot = form.querySelector('[data-slot="saved"]');
  bindSavedPasswords(main);

  // platform helper chips
  const panel = main.querySelector('#plat-panel');
  main.querySelectorAll('.chip').forEach((chip) => chip.addEventListener('click', () => {
    const open = chip.getAttribute('aria-expanded') === 'true';
    main.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-expanded', 'false'));
    if (open) { panel.hidden = true; return; }
    const g = PLATFORM_GUIDES.find((p) => p.key === chip.dataset.plat);
    chip.setAttribute('aria-expanded', 'true');
    panel.innerHTML = `<h3>${esc(g.name)}: what to have ready</h3><ul>${g.ready.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
      <p>SiteProof asks for a password by itself when it meets a password page or login box.</p>`;
    panel.hidden = false;
  }));

  // small server: fewer pages, no Lighthouse
  fetch('/api/health').then((r) => r.json()).then((h) => {
    if (!h.lowMemory) return;
    pagesEl.max = String(h.maxPages); pagesEl.value = '5';
    form.querySelector('#pages-hint').textContent = `From 1 to ${h.maxPages}. The home page is always included; more pages take longer.`;
    form.querySelector('[data-slot="speed"]').innerHTML = `<p class="soft-note">${icon('info', 20)}<span>The speed test isn’t available on this server (it needs more memory). Everything else is checked as normal.</span></p>`;
  }).catch(() => {});

  // opened from the checklist site with ?url=…: fill it in
  const preset = new URLSearchParams(location.search).get('url');
  if (preset && !urlEl.value) { urlEl.value = preset.slice(0, 2000); }
  const checkSaved = debounce(() => {
    const v = urlEl.value.trim();
    renderSaved(savedSlot, /\.[a-z]{2,}|localhost|\d+\.\d+\.\d+\.\d+/i.test(v) ? v : '');
  }, 500);
  urlEl.addEventListener('input', () => { errEl.textContent = ''; urlEl.removeAttribute('aria-invalid'); checkSaved(); });
  pagesEl.addEventListener('input', () => { pagesEl.removeAttribute('aria-invalid'); });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = urlEl.value.trim();
    if (!url) { errEl.textContent = 'Type or paste a website address first, for example yourstore.com.'; urlEl.setAttribute('aria-invalid', 'true'); urlEl.focus(); return; }
    let maxPages = Math.round(Number(pagesEl.value));
    const maxAllowed = Number(pagesEl.max) || 25;
    if (!Number.isFinite(maxPages) || maxPages < 1 || maxPages > maxAllowed) {
      errEl.textContent = `“How many pages to check” must be a number from 1 to ${maxAllowed}.`;
      form.querySelector('#more-options').open = true;
      pagesEl.setAttribute('aria-invalid', 'true'); pagesEl.focus(); return;
    }
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = 'Starting…';
    try {
      await startScan({ url, maxPages, lighthouse: !!form.querySelector('#lh')?.checked });
    } catch (err) {
      errEl.textContent = `${err.message} Check the address and press “Check site” to try again.`;
      urlEl.setAttribute('aria-invalid', 'true');
      btn.disabled = false; btn.innerHTML = `Check site ${icon('arrow', 20)}`; urlEl.focus();
    }
  });
  // opened from the checklist's "Check a website" box (?url=…&start=1): start straight away
  if (preset && new URLSearchParams(location.search).get('start') === '1') {
    history.replaceState(null, '', location.pathname);
    form.requestSubmit();
  }

  const recentSlot = main.querySelector('[data-slot="recent"]');
  try {
    const list = await api('/api/scans');
    if (!list.length) {
      recentSlot.innerHTML = `<p class="empty-state">${icon('spark', 24)}<span>No checks yet. Paste an address above and your reports will show up here.</span></p>`;
      return;
    }
    const stateWords = { queued: 'Waiting to start', running: 'Checking now', needs_access: 'Needs a password', error: 'Couldn’t finish' };
    const actionWords = { queued: 'See progress', running: 'See progress', needs_access: 'Enter password', error: 'See what happened' };
    const FIRST = 6;
    recentSlot.innerHTML = `<ul class="recent-list" id="recent-list">${list.map((s, idx) => {
      const host = hostOf(s.url);
      const done = s.state === 'done';
      const score = done ? s.summary?.score : undefined;
      const sw = done ? scoreWord(score, s.summary?.light) : null;
      const status = done
        ? (sw ? `<span class="word tone-${sw.tone}">${esc(sw.word)}</span><span class="sr-only">, score ${esc(score)} out of 100</span>` : '')
        : `<span class="pill state-${esc(s.state)}">${esc(stateWords[s.state] ?? s.state)}</span>`;
      return `<li class="scan-card"${idx >= FIRST ? ' hidden' : ''}>
        <div class="sc-top">${scoreRing(score, sw)}
          <div class="sc-main"><h3 class="sc-host">${esc(host)}</h3><p class="sc-url muted">${esc(s.url)}</p></div></div>
        <div class="sc-meta">${s.detection ? `<span class="badge">${esc(platformName(s.detection.platform))}</span>` : ''}${status}</div>
        <div class="sc-foot"><span class="muted small">${esc(fmtDate(s.createdAt))}</span>
          <a class="btn small" href="#/scan/${esc(s.id)}">${done ? 'Open report' : esc(actionWords[s.state] ?? 'Open')}<span class="sr-only"> for ${esc(host)}</span></a></div>
      </li>`;
    }).join('')}</ul>${list.length > FIRST ? `<p class="more-recent"><button type="button" class="btn" data-more aria-controls="recent-list" aria-expanded="false">Show all ${list.length} checks</button></p>` : ''}`;
    recentSlot.querySelector('[data-more]')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      const cards = [...recentSlot.querySelectorAll('.scan-card')];
      cards.forEach((c) => { c.hidden = false; });
      btn.closest('p').remove();
      cards[FIRST]?.querySelector('a')?.focus();
    });
  } catch (e) {
    recentSlot.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

// ---------- scan: progress / access / error / report ----------
const RUN_STEPS = ['Opening the site', 'Detecting the platform', 'Finding key pages', 'Loading the pages', 'Running the checks', 'Building your report'];
const CHECK_AREAS = 'Security, SEO, speed, accessibility, content and shop checks';

/** Which of RUN_STEPS is happening now, plus a small detail line for it. */
function runState(rec) {
  const s = rec.progress?.step ?? '';
  const pct = rec.progress?.pct ?? 0;
  if (rec.state === 'queued' && /^Waiting/.test(s)) return { i: 0, sub: 'Waiting for another check to finish first' };
  let m;
  if ((m = s.match(/^Running (.+) checks$/))) return pct >= 95 ? { i: 5, sub: '' } : { i: 4, sub: `Now: ${m[1]}` };
  if (/^Running checks/.test(s)) return { i: 4, sub: CHECK_AREAS };
  if ((m = s.match(/^Loading pages.*\((\d+) of (\d+)\)/))) return { i: 3, sub: `Page ${m[1]} of ${m[2]}, in a real browser` };
  if (/^Loading pages/.test(s)) return { i: 3, sub: '' };
  if (/^Finding key pages/.test(s)) return { i: 2, sub: 'Home, product, contact, policy pages and more' };
  if (/^Unlocking/.test(s)) return { i: 1, sub: 'Unlocking with your password' };
  if (/password/i.test(s)) return { i: 0, sub: 'Trying again with your password' };
  if (/^Opening/.test(s)) return rec.detection ? { i: 1, sub: '' } : { i: 0, sub: '' };
  if (s === 'Done' || pct >= 100) return { i: 5, sub: '' };
  return { i: 0, sub: '' };
}

function runStepsHtml(rec) {
  const { i, sub } = runState(rec);
  return RUN_STEPS.map((label, k) => {
    const cls = k < i ? 'done' : k === i ? 'now' : 'todo';
    const mark = k < i ? icon('check', 18) : k === i ? '' : String(k + 1);
    const state = k < i ? 'done' : k === i ? 'in progress' : 'to do';
    const extra = k === i ? (sub || (k === 4 ? CHECK_AREAS : '')) : '';
    return `<li class="${cls}"${k === i ? ' aria-current="step"' : ''}><span class="rs-icon" aria-hidden="true">${mark}</span>
      <span class="rs-label">${esc(label)}<span class="sr-only"> (${state})</span>${extra ? `<span class="rs-sub">${esc(extra)}</span>` : ''}</span></li>`;
  }).join('');
}

function platformBadge(rec) {
  const d = rec.detection;
  if (!d?.platform) return '';
  const what = d.platform === 'custom' ? 'Custom-built site' : `Built with ${platformName(d.platform)}`;
  return `<span class="badge big">${icon('check', 16)} ${esc(what)}${d.theme ? ` · theme ${esc(d.theme)}` : ''}</span>`;
}

function elapsedText(rec) {
  const t = Date.parse(rec.createdAt);
  if (!Number.isFinite(t)) return '';
  const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
  return sec < 60 ? `Started ${sec} s ago.` : `Started ${Math.floor(sec / 60)} min ago.`;
}

function progressHtml(rec) {
  const pct = Math.max(0, Math.min(100, rec.progress?.pct ?? 0));
  return `<section class="card pad progress-card" aria-labelledby="prog-h">
    <p class="eyebrow">Checking your site</p>
    <h1 id="prog-h">${esc(hostOf(rec.url))}</h1>
    <p class="muted url-line">${esc(rec.url)}</p>
    <div class="plat-row" data-slot="platform">${platformBadge(rec)}</div>
    <div class="pbar-row">
      <div class="pbar" role="progressbar" aria-label="Check progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>
      <span class="pbar-pct" data-slot="pct" aria-hidden="true">${pct}%</span>
    </div>
    <p class="sr-only" aria-live="polite" data-slot="live">${esc(RUN_STEPS[runState(rec).i])}</p>
    <ol class="run-steps" data-slot="steps">${runStepsHtml(rec)}</ol>
    <p class="eta">${icon('clock', 20)}<span>Usually takes 1–6 minutes.</span> <span class="muted" data-slot="elapsed">${esc(elapsedText(rec))}</span></p>
    <p class="muted leave-note">You can leave this page open: the report appears here automatically. It’s also saved under “Recent checks” on the home page.</p>
  </section>`;
}

function updateProgress(rec) {
  const pct = Math.max(0, Math.min(100, rec.progress?.pct ?? 0));
  const bar = main.querySelector('.pbar');
  if (!bar) return;
  bar.setAttribute('aria-valuenow', String(pct));
  bar.querySelector('i').style.width = `${pct}%`;
  main.querySelector('[data-slot="pct"]').textContent = `${pct}%`;
  const steps = main.querySelector('[data-slot="steps"]');
  const html = runStepsHtml(rec);
  if (steps.dataset.html !== html) { steps.innerHTML = html; steps.dataset.html = html; }
  const live = main.querySelector('[data-slot="live"]');
  const now = RUN_STEPS[runState(rec).i];
  if (live.textContent !== now) live.textContent = now; // announced only when the step changes
  const pl = main.querySelector('[data-slot="platform"]');
  const want = platformBadge(rec);
  if (pl.dataset.html !== want) { pl.innerHTML = want; pl.dataset.html = want; }
  main.querySelector('[data-slot="elapsed"]').textContent = elapsedText(rec);
}

function passwordField(id, name, label) {
  return `<div class="field"><label for="${id}">${label}</label>
    <div class="pw-wrap"><input id="${id}" name="${name}" type="password" autocomplete="off" spellcheck="false" required>
      <button type="button" class="btn" data-toggle="${id}" aria-controls="${id}" aria-pressed="false">Show<span class="sr-only"> password</span></button></div></div>`;
}

function accessHtml(rec) {
  const a = rec.access ?? { kind: 'basic', message: 'This site asks for a login.' };
  const platform = a.platform ?? rec.detection?.platform;
  const name = platformName(platform);
  const known = platform && platform !== 'custom';
  const isStore = platform === 'shopify' || platform === 'magento' || platform === 'woocommerce' || platform === 'bigcommerce';
  let fields;
  let help;
  let title;
  if (a.kind === 'basic') {
    title = 'This site needs a login';
    help = `<h2>Where to get it</h2><p>${esc(BASIC_HELP)}</p>`;
    fields = `<div class="field"><label for="a-user">Username</label><input id="a-user" name="user" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" required></div>
      ${passwordField('a-pass', 'pass', 'Password')}`;
  } else if (a.kind === 'password') {
    title = known ? `This ${esc(name)} ${isStore ? 'store' : 'site'} is password-protected` : 'This site is password-protected';
    const where = PASSWORD_HELP[platform] ?? 'Ask the developer or site owner for the site password.';
    help = `<h2>Where to find the password</h2><p>${esc(where)}</p>${a.storeAddress ? `<p class="muted small">Store found: <strong>${esc(a.storeAddress)}</strong> (you don't need to type this).</p>` : ''}${a.passwordUrl ? `<p class="muted small">Password page: ${esc(a.passwordUrl)}</p>` : ''}`;
    fields = passwordField('a-site', 'site', known ? `${esc(name)} ${platform === 'shopify' ? 'store' : 'site'} password` : 'Site password');
  } else {
    title = 'This site is hidden behind a coming-soon page';
    help = `<h2>What to do</h2><p>${esc(BYPASS_HELP)}</p>`;
    fields = `<div class="field"><label for="a-bypass">Bypass link</label><input id="a-bypass" name="bypass" type="text" inputmode="url" spellcheck="false" autocapitalize="off" required placeholder="https://example.com/?bypass=…"></div>`;
  }
  const remember = a.kind === 'bypass' ? '' : `
      <div class="field check"><input id="a-remember" type="checkbox" aria-describedby="a-remember-warn"><label for="a-remember">Remember on this browser for 7 days</label></div>
      <p id="a-remember-warn" class="warn-note">Leave this off on a shared or public computer. When it’s off, the password is kept only until you close the browser.</p>`;
  return `<section class="card pad access-card" aria-labelledby="access-h">
    <div class="card-icon">${icon('lock', 26)}</div>
    <p class="eyebrow">${esc(hostOf(rec.url))}${known ? ` · ${esc(name)}` : ''}</p>
    <h1 id="access-h">${title}</h1>
    <p class="access-msg" role="alert">${esc(a.message)}</p>
    <div class="where">${help}</div>
    <form id="access-form" novalidate>
      ${fields}
      ${remember}
      <p class="error" role="alert" data-slot="access-error"></p>
      <div class="btns"><button type="submit" class="btn primary big">${a.kind === 'bypass' ? 'Check the bypass link' : 'Continue the check'}</button>
        <a class="btn" href="#/">Cancel</a></div>
      <p class="privacy-note">The password is sent to the SiteProof server and kept only in an encrypted cookie for this one site. It’s never shown again in full and never appears in reports, screenshots or downloads.</p>
    </form>
    <div data-slot="saved" aria-live="polite"></div>
    ${savedPasswordsHtml()}
  </section>`;
}

function bindAccess(rec, resume) {
  const form = main.querySelector('#access-form');
  const err = form.querySelector('[data-slot="access-error"]');
  renderSaved(main.querySelector('[data-slot="saved"]'), rec.url);
  bindSavedPasswords(main);
  form.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', () => {
    const input = form.querySelector(`#${b.dataset.toggle}`);
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    b.setAttribute('aria-pressed', String(show));
    b.innerHTML = `${show ? 'Hide' : 'Show'}<span class="sr-only"> password</span>`;
  }));
  form.querySelectorAll('input').forEach((i) => i.addEventListener('input', () => { err.textContent = ''; i.removeAttribute('aria-invalid'); }));
  const fail = (sel, msg) => { err.textContent = msg; const el = form.querySelector(sel); el?.setAttribute('aria-invalid', 'true'); el?.focus(); };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    const kind = rec.access?.kind ?? 'basic';
    const val = (id) => form.querySelector(id)?.value ?? '';
    const remember = !!form.querySelector('#a-remember')?.checked;
    let body;
    if (kind === 'basic') {
      if (!val('#a-user')) { fail('#a-user', 'Enter the username.'); return; }
      if (!val('#a-pass')) { fail('#a-pass', 'Enter the password.'); return; }
      body = { basicUser: val('#a-user'), basicPass: val('#a-pass'), remember };
    } else if (kind === 'password') {
      if (!val('#a-site')) { fail('#a-site', 'Enter the password.'); return; }
      body = { sitePassword: val('#a-site'), remember };
    } else {
      const link = val('#a-bypass').trim();
      if (!link) { fail('#a-bypass', 'Paste the bypass link.'); return; }
      const opts = rec.options ?? {};
      try { await startScan({ url: link, maxPages: opts.maxPages ?? 10, lighthouse: opts.lighthouse ?? false }); } catch (x) { err.textContent = x.message; }
      return;
    }
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = 'Trying…';
    try {
      await api(`/api/scans/${encodeURIComponent(rec.id)}/access`, { method: 'POST', body });
      form.reset(); // don't keep the password in the page
      resume();
    } catch (x) {
      err.textContent = x.message; btn.disabled = false; btn.textContent = 'Continue the check';
    }
  });
  form.querySelector('input')?.focus();
}

function errorHtml(rec) {
  const tips = errorTips(rec.error);
  return `<section class="card pad error-card" aria-labelledby="err-h">
    <div class="card-icon warn">${icon('alert', 26)}</div>
    <p class="eyebrow">${esc(hostOf(rec.url))}</p>
    <h1 id="err-h">We couldn’t check this site</h1>
    <p class="error-box" role="alert">${esc(rec.error || 'Something went wrong.')}</p>
    <h2 class="h-small">What you can try</h2>
    <ul class="try-list">${tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
    <div class="btns"><button type="button" class="btn primary big" data-action="retry">Try again</button><a class="btn" href="#/">Check another site</a></div>
  </section>`;
}

async function rescan(rec, btn) {
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = 'Starting…'; }
  const opts = rec.options ?? {};
  try {
    await startScan({ url: rec.url, maxPages: opts.maxPages ?? 10, lighthouse: opts.lighthouse ?? false });
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = label || 'Try again'; }
    alert(e.message);
  }
}

/** "Copy share link" for the owner; a read-only note for someone viewing a shared link. */
function addShareControls(root, rec) {
  const bar = root.querySelector('.rp-actions');
  if (!bar) return;
  const status = document.createElement('p');
  status.className = 'muted small';
  status.setAttribute('role', 'status');
  if (rec.viewer === 'shared') {
    status.textContent = 'You are viewing a shared report (read-only).';
    bar.after(status);
    return;
  }
  if (rec.viewer !== 'owner') return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'rp-btn';
  btn.textContent = 'Copy share link';
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const { path } = await api(`/api/scans/${encodeURIComponent(rec.id)}/share`, { method: 'POST' });
      const link = location.origin + path;
      try {
        await navigator.clipboard.writeText(link);
        status.textContent = 'Share link copied. Anyone with the link can view this report. Making a new link turns the old one off.';
      } catch {
        status.textContent = `Copy this link: ${link}`;
      }
    } catch (e) {
      status.textContent = e.message;
    }
    btn.disabled = false;
  });
  bar.append(btn);
  bar.after(status);
}

async function renderScan(id, view) {
  const token = ++routeToken;
  let shown = ''; // which screen is on: 'progress' | 'access:<msg>' | 'error' | 'done'
  if (!renderScan.keep) main.innerHTML = '<section class="card pad progress-card"><h1>Loading…</h1></section>';

  const tick = async () => {
    if (token !== routeToken) return;
    let rec;
    try {
      rec = await api(`/api/scans/${encodeURIComponent(id)}`);
    } catch (e) {
      if (token !== routeToken) return;
      if (e.status === 404) {
        main.innerHTML = '<section class="card pad error-card"><h1>We couldn’t find this check</h1><p>It may have been removed. <a href="#/">Check a site</a>.</p></section>';
        focusHeading(); return;
      }
      pollTimer = setTimeout(tick, POLL_MS * 2); // network blip: keep trying
      return;
    }
    if (token !== routeToken) return;

    if (rec.state === 'done') {
      setTitle(`Report: ${hostOf(rec.url)}`);
      const host = document.createElement('div');
      host.className = 'report';
      main.replaceChildren(host);
      renderReport(host, rec, {
        view,
        openLightbox,
        onRescan: (btn) => rescan(rec, btn),
        onView: (v, focusTab) => {
          history.replaceState(null, '', `#/scan/${id}/${v}`);
          const y = window.scrollY;
          renderScan.keep = { focusTab: focusTab ? v : null, y };
          route();
        },
      });
      addShareControls(host, rec);
      const keep = renderScan.keep; renderScan.keep = null;
      if (keep) {
        window.scrollTo(0, keep.y);
        if (keep.focusTab) main.querySelector(`#tab-${keep.focusTab}`)?.focus();
        else main.querySelector('[role="tab"][aria-selected="true"]')?.focus();
      } else if (shown !== 'done') focusHeading();
      shown = 'done';
      return;
    }
    if (rec.state === 'error') {
      setTitle(`Scan failed: ${hostOf(rec.url)}`);
      main.innerHTML = errorHtml(rec);
      main.querySelector('[data-action="retry"]').addEventListener('click', (e) => rescan(rec, e.currentTarget));
      focusHeading();
      shown = 'error';
      return;
    }
    if (rec.state === 'needs_access') {
      const key = `access:${rec.access?.kind}:${rec.access?.message}`;
      if (shown !== key) {
        setTitle(`Password needed: ${hostOf(rec.url)}`);
        main.innerHTML = accessHtml(rec);
        bindAccess(rec, () => { shown = ''; pollTimer = setTimeout(tick, 300); });
        shown = key;
      }
      return; // wait for QA; polling resumes after they answer
    }
    // queued / running
    if (shown !== 'progress') {
      setTitle(`Checking ${hostOf(rec.url)}`);
      main.innerHTML = progressHtml(rec);
      focusHeading();
      shown = 'progress';
    } else updateProgress(rec);
    pollTimer = setTimeout(tick, POLL_MS);
  };
  tick();
}

// ---------- router ----------
function route() {
  stopPolling();
  routeToken++;
  const m = location.hash.match(/^#\/scan\/([\w-]+)(?:\/(pm|qa|dev))?/);
  if (m) renderScan(m[1], m[2] ?? 'pm');
  else renderHome().then(() => main.querySelector('#url')?.focus());
}

// ---------- print mode (PDF export) ----------
async function renderPrint() {
  const params = new URLSearchParams(location.search);
  const id = params.get('id');
  document.body.classList.add('print');
  try {
    const rec = await api(`/api/scans/${encodeURIComponent(id ?? '')}`);
    setTitle(`Report: ${hostOf(rec.url)}`);
    const host = document.createElement('div');
    host.className = 'report';
    main.replaceChildren(host);
    await renderReport(host, rec, { print: true });
    await Promise.all([...document.images].map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }))));
  } catch (e) {
    main.innerHTML = `<h1>Report not available</h1><p>${esc(e.message)}</p>`;
  }
  document.body.dataset.ready = '1';
}

if (document.body.dataset.mode === 'print' || new URLSearchParams(location.search).get('print') === '1') {
  renderPrint();
} else {
  window.addEventListener('hashchange', route);
  route();
}
