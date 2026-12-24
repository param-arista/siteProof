// SiteProof web app: home (start a scan), progress, access prompt, report.
// Routes: #/  ·  #/scan/<id>[/pm|qa|dev]. report.html?id=…&print=1 renders the print version for the PDF.
import { esc, api, fmtDate, hostOf, debounce } from './util.js';
import { platformName, LIGHT, PASSWORD_HELP, BASIC_HELP, BYPASS_HELP } from './labels.js';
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
  slot.innerHTML = `<div class="saved"><p><span aria-hidden="true">🔒</span> Saved for <b>${esc(data.host)}</b>:
    ${data.saved.map((s) => `${esc(s.kind)} (${esc(s.hint)})`).join(', ')}</p>
    <button type="button" class="btn small" data-remove>Remove</button></div>`;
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

// ---------- home ----------
async function renderHome() {
  setTitle('');
  main.innerHTML = `
  <section class="hero card">
    <h1>Check a website</h1>
    <p class="lead">Paste the address. SiteProof works out the platform (WordPress, Shopify, Magento…), runs every check it can and gives you a report everyone can read.</p>
    <form id="scan-form" novalidate>
      <label for="url" class="big-label">Website address</label>
      <div class="url-row">
        <input id="url" name="url" type="text" inputmode="url" autocomplete="url" spellcheck="false" required
          placeholder="example.com or https://staging.example.com" aria-describedby="url-hint url-error">
        <button type="submit" class="btn primary big">Check site</button>
      </div>
      <p id="url-hint" class="muted">Only the address is needed. If the site has a password page or a login box, SiteProof will ask for it.</p>
      <p id="url-error" class="error" role="alert"></p>
      <div data-slot="saved" aria-live="polite"></div>
      <fieldset class="options">
        <legend>Options</legend>
        <div class="field inline"><label for="pages">Pages to check</label>
          <input id="pages" name="pages" type="number" min="1" max="25" value="10" inputmode="numeric" aria-describedby="pages-hint">
          <span id="pages-hint" class="muted">1 to 25, home page included</span></div>
        <div class="field check"><input id="lh" name="lh" type="checkbox"><label for="lh">Include speed test (slower: adds about a minute)</label></div>
      </fieldset>
    </form>
  </section>
  <section class="card pad" aria-labelledby="recent-h">
    <h2 id="recent-h" class="h-section">Recent scans</h2>
    <div data-slot="recent"><p class="muted">Loading…</p></div>
  </section>
  <section class="card pad" aria-labelledby="pw-h">
    <h2 id="pw-h" class="h-section">Saved passwords</h2>
    <p class="muted">Site passwords and staging logins you choose to remember are kept in an encrypted cookie on this browser only, never in the report or exports.</p>
    <div class="btns" data-slot="forget"></div>
    <p class="muted" role="status" data-slot="forget-status"></p>
  </section>`;

  const form = main.querySelector('#scan-form');
  const urlEl = form.querySelector('#url');
  const errEl = form.querySelector('#url-error');
  const savedSlot = form.querySelector('[data-slot="saved"]');
  main.querySelector('[data-slot="forget"]').append(forgetAllButton(main.querySelector('[data-slot="forget-status"]')));
  // small server: fewer pages, no Lighthouse
  fetch('/api/health').then((r) => r.json()).then((h) => {
    if (!h.lowMemory) return;
    const pagesEl = form.querySelector('#pages');
    pagesEl.max = String(h.maxPages); pagesEl.value = '5';
    form.querySelector('#pages-hint').textContent = `1 to ${h.maxPages}, home page included`;
    const lh = form.querySelector('#lh');
    lh.checked = false; lh.disabled = true;
    form.querySelector('label[for="lh"]').textContent = 'Speed test is off on this server (not enough memory)';
  }).catch(() => {});

  // opened from the checklist site with ?url=…: fill it in
  const preset = new URLSearchParams(location.search).get('url');
  if (preset && !urlEl.value) { urlEl.value = preset.slice(0, 2000); }
  const checkSaved = debounce(() => {
    const v = urlEl.value.trim();
    renderSaved(savedSlot, /\.[a-z]{2,}|localhost|\d+\.\d+\.\d+\.\d+/i.test(v) ? v : '');
  }, 500);
  urlEl.addEventListener('input', () => { errEl.textContent = ''; urlEl.removeAttribute('aria-invalid'); checkSaved(); });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = urlEl.value.trim();
    if (!url) { errEl.textContent = 'Enter a website address.'; urlEl.setAttribute('aria-invalid', 'true'); urlEl.focus(); return; }
    const pagesEl = form.querySelector('#pages');
    let maxPages = Math.round(Number(pagesEl.value));
    const maxAllowed = Number(pagesEl.max) || 25;
    if (!Number.isFinite(maxPages) || maxPages < 1 || maxPages > maxAllowed) {
      errEl.textContent = `Pages to check must be a number from 1 to ${maxAllowed}.`;
      pagesEl.setAttribute('aria-invalid', 'true'); pagesEl.focus(); return;
    }
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = 'Starting…';
    try {
      await startScan({ url, maxPages, lighthouse: form.querySelector('#lh').checked });
    } catch (err) {
      errEl.textContent = err.message; urlEl.setAttribute('aria-invalid', 'true');
      btn.disabled = false; btn.textContent = 'Check site'; urlEl.focus();
    }
  });

  const recentSlot = main.querySelector('[data-slot="recent"]');
  try {
    const list = await api('/api/scans');
    if (!list.length) { recentSlot.innerHTML = '<p class="muted">No scans yet. Paste an address above to start.</p>'; return; }
    const stateWords = { queued: 'Waiting to start', running: 'Running', needs_access: 'Needs a password', error: 'Failed' };
    recentSlot.innerHTML = `<div class="tw"><table class="recent"><thead><tr><th scope="col">Site</th><th scope="col">Platform</th><th scope="col">Result</th><th scope="col">Date</th></tr></thead><tbody>
      ${list.map((s) => {
        const light = s.summary?.light;
        const result = s.state === 'done'
          ? `<span class="light light-${esc(light ?? 'none')}"><i aria-hidden="true"></i>${s.summary?.score ?? '—'}/100${light ? ` · ${esc(LIGHT[light].label)}` : ''}</span>`
          : `<span class="pill state-${esc(s.state)}">${esc(stateWords[s.state] ?? s.state)}</span>`;
        return `<tr><td><a href="#/scan/${esc(s.id)}">${esc(hostOf(s.url))}</a><br><span class="muted small">${esc(s.url)}</span></td>
          <td>${esc(s.detection ? platformName(s.detection.platform) : '—')}</td><td>${result}</td><td class="nowrap">${esc(fmtDate(s.createdAt))}</td></tr>`;
      }).join('')}</tbody></table></div>`;
  } catch (e) {
    recentSlot.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

// ---------- scan: progress / access / error / report ----------
function progressHtml(rec) {
  const pct = Math.max(0, Math.min(100, rec.progress?.pct ?? 0));
  const d = rec.detection;
  return `<section class="card pad progress-card">
    <p class="eyebrow">Checking</p>
    <h1>${esc(hostOf(rec.url))}</h1>
    <p class="muted">${esc(rec.url)}</p>
    <div class="pbar" role="progressbar" aria-label="Scan progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>
    <p class="step" aria-live="polite" data-slot="step"><b data-slot="pct">${pct}%</b> · <span data-slot="steptext">${esc(rec.progress?.step ?? 'Starting')}</span></p>
    <p class="detected" data-slot="platform" aria-live="polite">${d ? `Detected: <b>${esc(platformName(d.platform))}</b>${d.theme ? ` · theme ${esc(d.theme)}` : ''}` : ''}</p>
    <p class="muted">A scan takes 1–5 minutes. You can leave this page: the scan keeps running and appears under Recent scans.</p>
  </section>`;
}

function updateProgress(rec) {
  const pct = Math.max(0, Math.min(100, rec.progress?.pct ?? 0));
  const bar = main.querySelector('.pbar');
  if (!bar) return;
  bar.setAttribute('aria-valuenow', String(pct));
  bar.querySelector('i').style.width = `${pct}%`;
  const st = main.querySelector('[data-slot="steptext"]');
  if (st.textContent !== (rec.progress?.step ?? '')) {
    main.querySelector('[data-slot="pct"]').textContent = `${pct}%`;
    st.textContent = rec.progress?.step ?? '';
  }
  const pl = main.querySelector('[data-slot="platform"]');
  const d = rec.detection;
  const want = d ? `Detected: <b>${esc(platformName(d.platform))}</b>${d.theme ? ` · theme ${esc(d.theme)}` : ''}` : '';
  if (pl.innerHTML !== want) pl.innerHTML = want;
}

function accessHtml(rec) {
  const a = rec.access ?? { kind: 'basic', message: 'This site asks for a login.' };
  const platform = a.platform ?? rec.detection?.platform;
  const name = platformName(platform);
  let fields;
  let help;
  if (a.kind === 'basic') {
    help = `<p>${esc(BASIC_HELP)}</p>`;
    fields = `
      <div class="field"><label for="a-user">Username</label><input id="a-user" name="user" type="text" autocomplete="off" spellcheck="false" required></div>
      <div class="field"><label for="a-pass">Password</label><input id="a-pass" name="pass" type="password" autocomplete="off" required></div>`;
  } else if (a.kind === 'password') {
    const where = PASSWORD_HELP[platform] ?? 'Ask the developer or site owner for the site password.';
    help = `<p><b>Where to find it:</b> ${esc(where)}</p>${a.passwordUrl ? `<p class="muted">Password page: ${esc(a.passwordUrl)}</p>` : ''}`;
    fields = `<div class="field"><label for="a-site">${platform && platform !== 'custom' ? `${esc(name)} ${platform === 'shopify' ? 'store' : 'site'} password` : 'Site password'}</label>
      <input id="a-site" name="site" type="password" autocomplete="off" required></div>`;
  } else {
    help = `<p>${esc(BYPASS_HELP)}</p>`;
    fields = `<div class="field"><label for="a-bypass">Bypass link</label><input id="a-bypass" name="bypass" type="text" inputmode="url" spellcheck="false" required placeholder="https://example.com/?bypass=…"></div>`;
  }
  const remember = a.kind === 'bypass' ? '' : `
      <div class="field check"><input id="a-remember" type="checkbox" aria-describedby="a-remember-warn"><label for="a-remember">Remember on this browser for 7 days</label></div>
      <p id="a-remember-warn" class="warn-note">Leave this off on a shared or public computer: anyone using this browser could scan the site with the saved password. Off = this browser session only.</p>`;
  return `<section class="card pad access-card" aria-labelledby="access-h">
    <p class="eyebrow">${esc(hostOf(rec.url))}${platform ? ` · ${esc(name)}` : ''}</p>
    <h1 id="access-h">${a.kind === 'basic' ? 'This site needs a login' : a.kind === 'password' ? 'This site is password-protected' : 'This site is hidden behind a coming-soon page'}</h1>
    <p class="access-msg" role="alert">${esc(a.message)}</p>
    ${help}
    <form id="access-form" novalidate>
      ${fields}
      ${remember}
      <p class="error" role="alert" data-slot="access-error"></p>
      <div class="btns"><button type="submit" class="btn primary">${a.kind === 'bypass' ? 'Scan the bypass link' : 'Continue the scan'}</button>
        <a class="btn" href="#/">Cancel</a></div>
      <p class="muted small">The password goes to the SiteProof server and is kept only in an encrypted cookie for this one site. It is never shown again in full, and never written to reports, screenshots or exports.</p>
    </form>
    <div data-slot="saved" aria-live="polite"></div>
    <div class="btns" data-slot="forget"></div>
    <p class="muted" role="status" data-slot="forget-status"></p>
  </section>`;
}

function bindAccess(rec, resume) {
  const form = main.querySelector('#access-form');
  const err = form.querySelector('[data-slot="access-error"]');
  renderSaved(main.querySelector('[data-slot="saved"]'), rec.url);
  main.querySelector('[data-slot="forget"]').append(forgetAllButton(main.querySelector('[data-slot="forget-status"]')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    const kind = rec.access?.kind ?? 'basic';
    const val = (id) => form.querySelector(id)?.value ?? '';
    const remember = !!form.querySelector('#a-remember')?.checked;
    let body;
    if (kind === 'basic') {
      if (!val('#a-user')) { err.textContent = 'Enter the username.'; form.querySelector('#a-user').focus(); return; }
      body = { basicUser: val('#a-user'), basicPass: val('#a-pass'), remember };
    } else if (kind === 'password') {
      if (!val('#a-site')) { err.textContent = 'Enter the password.'; form.querySelector('#a-site').focus(); return; }
      body = { sitePassword: val('#a-site'), remember };
    } else {
      const link = val('#a-bypass').trim();
      if (!link) { err.textContent = 'Paste the bypass link.'; return; }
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
      err.textContent = x.message; btn.disabled = false; btn.textContent = 'Continue the scan';
    }
  });
  form.querySelector('input')?.focus();
}

function errorHtml(rec) {
  return `<section class="card pad">
    <p class="eyebrow">${esc(hostOf(rec.url))}</p>
    <h1>The scan couldn't finish</h1>
    <p class="error-box" role="alert">${esc(rec.error || 'Something went wrong.')}</p>
    <div class="btns"><button type="button" class="btn primary" data-action="retry">Try again</button><a class="btn" href="#/">Check another site</a></div>
  </section>`;
}

async function rescan(rec, btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Starting…'; }
  const opts = rec.options ?? {};
  try {
    await startScan({ url: rec.url, maxPages: opts.maxPages ?? 10, lighthouse: opts.lighthouse ?? false });
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = 'Scan again'; }
    alert(e.message);
  }
}

async function renderScan(id, view) {
  const token = ++routeToken;
  let shown = ''; // which screen is on: 'progress' | 'access:<msg>' | 'error' | 'done'
  if (!renderScan.keep) main.innerHTML = '<section class="card pad"><h1>Loading the scan…</h1></section>';

  const tick = async () => {
    if (token !== routeToken) return;
    let rec;
    try {
      rec = await api(`/api/scans/${encodeURIComponent(id)}`);
    } catch (e) {
      if (token !== routeToken) return;
      if (e.status === 404) {
        main.innerHTML = '<section class="card pad"><h1>Scan not found</h1><p>It may have been removed. <a href="#/">Check a site</a>.</p></section>';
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
