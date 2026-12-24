// The report screen: header, category scores, PM / QA / Developer views, pages, exports.
// Also used in print mode (report.html?id=…&print=1) for the PDF export.
import { esc, api, fmtDate, hostOf, pathOf, fileUrl } from './util.js';
import {
  STATUS, statusLabel, SEVERITY, sevLabel, EFFORT_ORDER, LIGHT, platformName, ENVIRONMENT,
  manualSteps, ALWAYS_MANUAL, GLOSSARY,
} from './labels.js';

const HIDDEN_BY_DEFAULT = new Set(['not_run', 'na']);
const VIEWS = [
  { key: 'pm', label: 'PM view', hint: 'Summary in plain words' },
  { key: 'qa', label: 'QA view', hint: 'Every check with evidence' },
  { key: 'dev', label: 'Developer view', hint: 'Adds rules, selectors and raw data' },
];

const sevOrder = (r) => SEVERITY[r.severity]?.order ?? 9;
const effOrder = (r) => EFFORT_ORDER[r.meta?.effort] ?? 3;
const statusOrder = (r) => STATUS[r.status]?.order ?? 9;
const shortSection = (name) => String(name ?? '').replace(/\s*\(.*\)\s*$/, '');
const headline = (r) => r.meta?.plain || r.meta?.check || r.id;
const isProblem = (r) => r.status === 'fail' || r.status === 'warn';

/** Rank problems: severity, then effort (quick wins first), then fail before warn. */
export function rankIssues(results) {
  return results.filter(isProblem).sort((a, b) =>
    sevOrder(a) - sevOrder(b) || effOrder(a) - effOrder(b) || (a.status === 'fail' ? 0 : 1) - (b.status === 'fail' ? 0 : 1));
}

const GLOSS_RE = new RegExp(`\\b(${Object.keys(GLOSSARY).join('|')})\\b`, 'g');
/** Escape text and add hover explanations to technical words. */
function gloss(text) {
  return esc(text).replace(GLOSS_RE, (m) => `<abbr title="${esc(GLOSSARY[m])}" tabindex="0">${m}</abbr>`);
}

const pill = (cls, label, title) => `<span class="pill ${cls}"${title ? ` title="${esc(title)}"` : ''}>${esc(label)}</span>`;
const statusPill = (s) => pill(`st-${esc(s)}`, statusLabel(s), STATUS[s]?.hint);
const sevPill = (s) => pill(`sev-${esc(s)}`, sevLabel(s));
const effPill = (e) => (e && e !== '—' ? pill(`eff-${esc(e)}`, e) : '');

function lightBadge(light, big = false) {
  if (!light) return `<span class="light light-none${big ? ' big' : ''}"><i aria-hidden="true"></i>No score yet</span>`;
  return `<span class="light light-${esc(light)}${big ? ' big' : ''}"><i aria-hidden="true"></i>${esc(LIGHT[light].label)}: ${esc(LIGHT[light].text)}</span>`;
}

// ---------- pieces ----------

function headerHtml(rec, print) {
  const d = rec.detection ?? {};
  const s = rec.summary ?? {};
  const bits = [
    platformName(d.platform) + (d.version ? ` ${d.version}` : ''),
    d.theme ? `Theme: ${d.theme}` : '',
    ENVIRONMENT[d.environment] ?? '',
    d.isStore ? 'Online store' : '',
  ].filter(Boolean);
  const fails = s.failedBySeverity ?? {};
  const sevCounts = ['C', 'H', 'M', 'L'].map((k) => `<li><b>${fails[k] ?? 0}</b> ${esc(sevLabel(k).toLowerCase())}</li>`).join('');
  const exportsHtml = print ? '' : `
    <div class="exports" role="group" aria-label="Download the report">
      <a class="btn" href="/api/scans/${esc(rec.id)}/report.pdf" download>PDF <span class="sr-only">report</span></a>
      <a class="btn" href="/api/scans/${esc(rec.id)}/export.csv" download>CSV <span class="sr-only">(Excel / Jira)</span></a>
      <a class="btn" href="/api/scans/${esc(rec.id)}/export.json" download>JSON</a>
      <button type="button" class="btn" data-action="rescan">Scan again</button>
    </div>`;
  return `
  <section class="card report-head" aria-labelledby="report-title">
    <div class="rh-main">
      <p class="eyebrow">QA report</p>
      <h1 id="report-title" tabindex="-1">${esc(hostOf(rec.url))}</h1>
      <p class="rh-url"><a href="${esc(rec.url)}" target="_blank" rel="noopener noreferrer">${esc(rec.url)}<span class="sr-only"> (opens in a new tab)</span></a></p>
      <p class="rh-meta">${bits.map(esc).join(' · ')}</p>
      <p class="rh-date">Checked ${esc(fmtDate(rec.finishedAt || rec.createdAt))} · ${rec.pages?.length ?? 0} page${rec.pages?.length === 1 ? '' : 's'}</p>
      ${exportsHtml}
    </div>
    <div class="rh-score">
      <div class="score-num" aria-label="Overall score ${s.score ?? 'not available'} out of 100">${s.score ?? '—'}<small>/100</small></div>
      ${lightBadge(s.light, true)}
      <p class="sr-heading">Problems found</p>
      <ul class="sev-counts">${sevCounts}</ul>
    </div>
    ${rec.notes?.length ? `<div class="notes-box"><h2 class="h-small">Notes about this scan</h2><ul>${rec.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></div>` : ''}
  </section>`;
}

function categoriesHtml(rec) {
  const cats = rec.summary?.categories ?? [];
  if (!cats.length) return '';
  const cards = cats.map((c) => {
    const n = c.counts ?? {};
    const score = c.score;
    const tone = score === null ? 'none' : score >= 90 ? 'green' : score >= 70 ? 'amber' : 'red';
    const parts = [
      n.fail ? `${n.fail} fail` : '', n.warn ? `${n.warn} warning${n.warn > 1 ? 's' : ''}` : '',
      n.pass ? `${n.pass} pass` : '', n.manual ? `${n.manual} by hand` : '',
    ].filter(Boolean).join(' · ');
    return `<li class="cat tone-${tone}">
      <span class="cat-name">${esc(shortSection(c.name))}</span>
      <span class="cat-score">${score === null ? '—' : score}<small>${score === null ? ' not scored' : '/100'}</small></span>
      <span class="bar" aria-hidden="true"><i style="width:${score ?? 0}%"></i></span>
      <span class="cat-counts">${esc(parts || 'Nothing scored')}</span>
    </li>`;
  }).join('');
  return `<section aria-labelledby="cats-h" class="cats-wrap"><h2 id="cats-h" class="h-section">Score by area</h2><ul class="cats">${cards}</ul></section>`;
}

function countTable(title, obj, order) {
  const rows = Object.entries(obj ?? {}).filter(([k]) => k && k !== '—')
    .sort((a, b) => (order ? (order[a[0]] ?? 9) - (order[b[0]] ?? 9) : b[1] - a[1]));
  if (!rows.length) return `<div class="count-box"><h3>${esc(title)}</h3><p class="muted">Nothing to fix.</p></div>`;
  const max = Math.max(...rows.map((r) => r[1]));
  return `<div class="count-box"><h3>${esc(title)}</h3><ul class="count-list">${rows.map(([k, v]) => `
    <li><span class="cl-k">${esc(k)}</span><span class="cl-bar" aria-hidden="true"><i style="width:${Math.round((v / max) * 100)}%"></i></span><b>${v}</b></li>`).join('')}</ul></div>`;
}

function pmHtml(rec) {
  const results = rec.results ?? [];
  const top = rankIssues(results).slice(0, 10);
  const c = rec.summary?.counts ?? {};
  const toFix = (c.fail ?? 0) + (c.warn ?? 0);
  const glance = [
    ['need fixing', toFix, 'bad'], ['passed', c.pass ?? 0, 'good'], ['to check by hand', c.manual ?? 0, ''],
    ["couldn't test", c.blocked ?? 0, ''],
  ].map(([k, v, cls]) => `<li class="${cls}"><b>${v}</b> ${esc(k)}</li>`).join('');
  const topHtml = top.length ? `<ol class="top-issues">${top.map((r) => `
      <li>
        <div class="ti-head">${statusPill(r.status)} <span class="ti-h">${esc(headline(r))}</span></div>
        <p class="ti-msg">${esc(r.message)}</p>
        <p class="ti-meta">${sevPill(r.severity)} <span>Fix by: <b>${esc(r.meta?.fixBy ?? '—')}</b></span> ${effPill(r.meta?.effort)}</p>
      </li>`).join('')}</ol>`
    : '<p class="empty-note">No problems found by the automatic checks. Do the manual checks in the QA view.</p>';
  return `
  <div class="pm">
    <section class="card pad" aria-labelledby="glance-h">
      <h2 id="glance-h" class="h-section">At a glance</h2>
      <ul class="glance">${glance}</ul>
      <p class="changes muted" data-slot="changes">Looking for an earlier scan of this site…</p>
    </section>
    <section class="card pad" aria-labelledby="top-h">
      <h2 id="top-h" class="h-section">Top ${top.length || ''} issues to fix</h2>
      <p class="muted">Most serious first; quick fixes before big ones.</p>
      ${topHtml}
    </section>
    <section class="card pad" aria-labelledby="who-h">
      <h2 id="who-h" class="h-section">Who fixes what</h2>
      <div class="count-grid">
        ${countTable('By who fixes it', rec.summary?.byFixBy)}
        ${countTable('By size of the fix', rec.summary?.byEffort, EFFORT_ORDER)}
      </div>
    </section>
  </div>`;
}

function shotsHtml(r, scanId, print) {
  const shots = (r.evidence ?? []).filter((e) => e.screenshot);
  if (!shots.length) return '';
  return `<div class="shots">${shots.map((e) => {
    const src = fileUrl(scanId, e.screenshot);
    const cap = e.detail || headline(r);
    const img = `<img src="${esc(src)}" alt="Screenshot: ${esc(cap)}" loading="${print ? 'eager' : 'lazy'}">`;
    return print ? `<figure>${img}<figcaption>${esc(cap)}</figcaption></figure>`
      : `<button type="button" class="shot" data-lightbox="${esc(src)}" data-caption="${esc(cap)}">${img}<span class="sr-only">Open larger</span></button>`;
  }).join('')}</div>`;
}

function stepsHtml(r) {
  const m = manualSteps(r);
  if (!m) return '';
  return `<div class="steps"><p class="steps-h">How to check by hand <span class="muted">(${esc(m.who)})</span></p><ol>${m.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div>`;
}

function techHtml(r, mode) {
  const ev = r.evidence ?? [];
  const m = r.meta ?? {};
  const evList = ev.length ? `<ul class="ev">${ev.map((e) => `<li>
      <span>${gloss(e.detail)}</span>
      ${e.url ? (mode === 'dev'
        ? `<br><a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer" class="url">${esc(e.url)}</a>`
        : `<br><span class="muted">Page: ${esc(pathOf(e.url))}</span>`) : ''}
      ${mode === 'dev' && e.selector ? `<br><span class="k">Selector</span> <code>${esc(e.selector)}</code>` : ''}
      ${mode === 'dev' && e.snippet ? `<pre><code>${esc(e.snippet)}</code></pre>` : ''}
      ${mode === 'dev' && e.screenshot ? `<br><span class="k">File</span> <code>${esc(e.screenshot)}</code>` : ''}
    </li>`).join('')}</ul>` : '';
  if (mode !== 'dev') {
    if (!ev.length && !m.check) return '';
    return `<details class="tech"><summary>Details</summary><div class="tech-body">
      <p><span class="k">Check</span> ${esc(m.check)}</p>${evList}</div></details>`;
  }
  const rows = [
    ['Check ID', `<code>${esc(r.id)}</code>`],
    ['Check', esc(m.check)],
    ['Rule', gloss(m.rule)],
    m.wcag ? ['WCAG', gloss(m.wcag)] : null,
    ['Automation', esc({ A: 'Fully automatic', P: 'Automatic flag, a person confirms', M: 'Manual' }[m.auto] ?? m.auto)],
    ['Applies to', esc((m.applies ?? []).join(', '))],
    ['Status code', `<code>${esc(r.status)}</code>`],
  ].filter(Boolean);
  return `<details class="tech"><summary>Technical details</summary><div class="tech-body">
    <dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>
    ${evList}
    ${r.data ? `<p class="k">Data</p><pre><code>${esc(JSON.stringify(r.data, null, 2))}</code></pre>` : ''}
  </div></details>`;
}

function resultHtml(r, mode, scanId, print) {
  const m = r.meta ?? {};
  return `<article class="res rs-${esc(r.status)}" id="r-${esc(r.id)}">
    <div class="res-top">${statusPill(r.status)}<h4 class="res-h">${esc(headline(r))}</h4>${mode === 'dev' ? `<code class="rid">${esc(r.id)}</code>` : ''}</div>
    <p class="res-msg">${gloss(r.message)}</p>
    ${shotsHtml(r, scanId, print)}
    <p class="res-meta">${sevPill(r.severity)}
      <span>Fix by: <b>${esc(m.fixBy ?? '—')}</b></span>
      ${m.effort && m.effort !== '—' ? `<span>Effort: ${effPill(m.effort)}</span>` : ''}
      <span>Who confirms: <b>${esc(m.whoConfirms ?? '—')}</b></span>
    </p>
    ${stepsHtml(r)}
    ${techHtml(r, print ? 'qa' : mode)}
  </article>`;
}

function filterResults(results, f) {
  const q = f.q.trim().toLowerCase();
  return results.filter((r) => {
    if (!f.showHidden && HIDDEN_BY_DEFAULT.has(r.status) && f.status !== r.status) return false;
    if (f.status && r.status !== f.status) return false;
    if (f.severity && r.severity !== f.severity) return false;
    if (f.fixBy && r.meta?.fixBy !== f.fixBy) return false;
    if (f.who && r.meta?.whoConfirms !== f.who) return false;
    if (q) {
      const hay = [r.id, r.message, r.meta?.plain, r.meta?.check, r.meta?.sectionName, r.meta?.rule,
        ...(r.evidence ?? []).map((e) => `${e.detail} ${e.url ?? ''}`)].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function groupedHtml(results, mode, scanId, print) {
  const auto = results.filter((r) => r.status !== 'manual');
  const sections = new Map();
  for (const r of auto) {
    const key = r.meta?.section ?? '?';
    if (!sections.has(key)) sections.set(key, { name: r.meta?.sectionName ?? 'Other', items: [] });
    sections.get(key).items.push(r);
  }
  const ordered = [...sections.entries()].sort((a, b) => Number(a[0]) - Number(b[0]));
  if (!ordered.length) return '<p class="empty-note">No checks match these filters.</p>';
  return ordered.map(([, s]) => {
    s.items.sort((a, b) => statusOrder(a) - statusOrder(b) || sevOrder(a) - sevOrder(b));
    const counts = {};
    for (const r of s.items) counts[r.status] = (counts[r.status] ?? 0) + 1;
    const small = Object.entries(counts).sort((a, b) => (STATUS[a[0]]?.order ?? 9) - (STATUS[b[0]]?.order ?? 9))
      .map(([k, v]) => `${v} ${statusLabel(k).toLowerCase()}`).join(' · ');
    return `<section class="card group"><h3 class="group-h">${esc(shortSection(s.name))} <small>${esc(small)}</small></h3>
      <div class="group-body">${s.items.map((r) => resultHtml(r, mode, scanId, print)).join('')}</div></section>`;
  }).join('');
}

function ticksKey(id) { return `sp_ticks_${id}`; }
function loadTicks(id) {
  try { return new Set(JSON.parse(localStorage.getItem(ticksKey(id)) ?? '[]')); } catch { return new Set(); }
}

function manualHtml(results, mode, scanId, print, ticks) {
  const manual = results.filter((r) => r.status === 'manual');
  const tick = (key, label) => print
    ? `<span class="box" aria-hidden="true"></span><span>${label}</span>`
    : `<input type="checkbox" id="tick-${esc(key)}" data-tick="${esc(key)}" ${ticks.has(key) ? 'checked' : ''}><label for="tick-${esc(key)}">${label}</label>`;
  const items = manual.map((r) => `<li class="manual-item">
      <div class="tick">${tick(r.id, `<b>${esc(headline(r))}</b>`)}</div>
      <p class="res-msg">${esc(r.message)}</p>
      ${shotsHtml(r, scanId, print)}
      <p class="res-meta">${sevPill(r.severity)} <span>Who confirms: <b>${esc(r.meta?.whoConfirms ?? '—')}</b></span>${mode === 'dev' ? ` <code class="rid">${esc(r.id)}</code>` : ''}</p>
      ${stepsHtml(r)}
    </li>`).join('');
  const always = ALWAYS_MANUAL.map((t, i) => `<li class="tick">${tick(`always-${i}`, esc(t))}</li>`).join('');
  return `<section class="card pad manual" aria-labelledby="manual-h">
    <h3 id="manual-h" class="h-section">Manual checks <small class="muted">${manual.length} for this site</small></h3>
    <p class="muted">These need a person. Tick them off as you go${print ? '' : ' (ticks are saved on this browser only)'}.</p>
    ${items ? `<ul class="manual-list">${items}</ul>` : '<p class="empty-note">No manual checks match these filters.</p>'}
    <h4 class="h-small">What a website address alone can't check</h4>
    <ul class="always">${always}</ul>
  </section>`;
}

function selectHtml(id, label, values, labelFn = (v) => v) {
  return `<div class="field"><label for="${id}">${esc(label)}</label><select id="${id}">
    <option value="">All</option>${values.map((v) => `<option value="${esc(v)}">${esc(labelFn(v))}</option>`).join('')}</select></div>`;
}

function filtersHtml(results) {
  const uniq = (fn) => [...new Set(results.map(fn).filter((v) => v && v !== '—'))];
  const statuses = uniq((r) => r.status).sort((a, b) => (STATUS[a]?.order ?? 9) - (STATUS[b]?.order ?? 9));
  const sevs = uniq((r) => r.severity).sort((a, b) => (SEVERITY[a]?.order ?? 9) - (SEVERITY[b]?.order ?? 9));
  const hiddenCount = results.filter((r) => HIDDEN_BY_DEFAULT.has(r.status)).length;
  return `<div class="filters" role="search" aria-label="Filter checks">
    <div class="field grow"><label for="f-q">Search</label><input id="f-q" type="search" placeholder="Words, check ID, page…" autocomplete="off"></div>
    ${selectHtml('f-status', 'Status', statuses, statusLabel)}
    ${selectHtml('f-sev', 'Severity', sevs, sevLabel)}
    ${selectHtml('f-fix', 'Fix by', uniq((r) => r.meta?.fixBy).sort())}
    ${selectHtml('f-who', 'Who confirms', uniq((r) => r.meta?.whoConfirms).sort())}
    <div class="field check"><input type="checkbox" id="f-hidden"><label for="f-hidden">Show “Not checked” and “Doesn't apply” (${hiddenCount})</label></div>
  </div>
  <p class="muted result-count" aria-live="polite" data-slot="count"></p>`;
}

function devExtrasHtml(rec) {
  const d = rec.detection ?? {};
  const list = (t, arr) => `<dt>${esc(t)}</dt><dd>${arr?.length ? arr.map((x) => `<code>${esc(x)}</code>`).join(' ') : '—'}</dd>`;
  return `<section class="card pad" aria-labelledby="det-h">
    <h3 id="det-h" class="h-section">Detection</h3>
    <dl class="kv">
      <dt>Platform</dt><dd><code>${esc(d.platform ?? '—')}</code>${d.version ? ` <code>${esc(d.version)}</code>` : ''}</dd>
      <dt>Theme</dt><dd>${esc(d.theme ?? '—')}</dd>
      <dt>Environment</dt><dd><code>${esc(d.environment ?? '—')}</code></dd>
      ${list('Plugins / apps', d.plugins)}${list('Front end', d.frontEnd)}${list('Hosting', d.hosting)}${list('Signals', d.signals)}
      <dt>Scan ID</dt><dd><code>${esc(rec.id)}</code></dd>
      <dt>Raw data</dt><dd><a href="/api/scans/${esc(rec.id)}" target="_blank" rel="noopener">/api/scans/${esc(rec.id)}<span class="sr-only"> (opens in a new tab)</span></a></dd>
    </dl>
  </section>`;
}

function pagesHtml(rec, print) {
  const pages = rec.pages ?? [];
  if (!pages.length) return '';
  return `<section class="card pad pages" aria-labelledby="pages-h">
    <h2 id="pages-h" class="h-section">Pages checked <small class="muted">${pages.length}</small></h2>
    <ul class="page-grid">${pages.map((p) => {
      const src = p.screenshot ? fileUrl(rec.id, p.screenshot) : '';
      const thumb = src
        ? (print ? `<img src="${esc(src)}" alt="" loading="eager">`
          : `<button type="button" class="thumb" data-lightbox="${esc(src)}" data-caption="${esc(p.url)}"><img src="${esc(src)}" alt="Screenshot of ${esc(pathOf(p.url))}" loading="lazy"></button>`)
        : '<div class="thumb none" aria-hidden="true">No screenshot</div>';
      return `<li class="page">${thumb}
        <a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" class="pg-path">${esc(pathOf(p.url))}<span class="sr-only"> (opens in a new tab)</span></a>
        <span class="muted">${esc(p.kind)} · ${p.status ? `HTTP ${esc(p.status)}` : 'no answer'}</span></li>`;
    }).join('')}</ul>
  </section>`;
}

// ---------- Browsers & devices (RES-07 matrix, RES-09 before / after) ----------
// Rendered generically: the field names in RES-07's data may vary, so values are found by key pattern.

/** First value of `obj` whose key matches `re` (case-insensitive). */
function pick(obj, re) {
  if (!obj || typeof obj !== 'object') return undefined;
  const k = Object.keys(obj).find((key) => re.test(key));
  return k === undefined ? undefined : obj[k];
}
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** The per-combination rows in a result's data: the first array of objects found (data itself, or one level down). */
function comboRows(data) {
  if (Array.isArray(data)) return data.filter((x) => x && typeof x === 'object');
  if (!data || typeof data !== 'object') return [];
  for (const v of Object.values(data)) if (Array.isArray(v) && v.some((x) => x && typeof x === 'object')) return v.filter((x) => x && typeof x === 'object');
  return [];
}

function deviceGroup(label, row) {
  const s = `${label} ${pick(row, /type|form|class|category|group/i) ?? ''}`.toLowerCase();
  if (/ipad|tablet|\btab\b|galaxy tab|surface/.test(s)) return 'Tablet';
  if (/iphone|pixel|galaxy|android|phone|mobile|moto|oneplus/.test(s)) return 'Phone';
  return 'Desktop';
}

function rowStatus(row) {
  const st = String(pick(row, /^(status|result|verdict)$/i) ?? '').toLowerCase();
  if (['pass', 'warn', 'fail', 'blocked', 'error'].includes(st)) return st;
  if (st === 'ok') return 'pass';
  const loaded = pick(row, /load/i);
  const nav = pick(row, /nav/i);
  if (loaded === false || nav === false) return 'fail';
  const errors = Number(pick(row, /error/i) ?? 0) || (Array.isArray(pick(row, /error/i)) ? pick(row, /error/i).length : 0);
  const overflow = pick(row, /overflow|scroll/i);
  const broken = pick(row, /broken|image/i);
  const brokenN = Array.isArray(broken) ? broken.length : Number(broken ?? 0) || 0;
  if (overflow === true || brokenN > 0 || errors > 0) return 'warn';
  return 'pass';
}

function rowFacts(row) {
  if (!row) return [];
  const facts = [];
  const yes = (v) => v === true || v === 'yes' || v === 1;
  const loaded = pick(row, /load/i);
  if (loaded !== undefined && typeof loaded !== 'number') facts.push([yes(loaded) ? 'Page loaded' : "Page didn't load", !yes(loaded)]);
  else if (typeof loaded === 'number') facts.push([`Loaded in ${(loaded / 1000).toFixed(1)} s`, false]);
  const nav = pick(row, /nav/i);
  if (nav !== undefined) facts.push([yes(nav) ? 'Menu works' : "Menu didn't work", !yes(nav)]);
  const errV = pick(row, /error/i);
  const errN = Array.isArray(errV) ? errV.length : Number(errV);
  if (errV !== undefined && Number.isFinite(errN)) facts.push([errN ? `${errN} code error${errN > 1 ? 's' : ''}` : 'No code errors', errN > 0]);
  const ov = pick(row, /overflow|scroll/i);
  if (ov !== undefined) facts.push([yes(ov) ? 'Scrolls sideways' : 'No sideways scrolling', yes(ov)]);
  const br = pick(row, /broken|image/i);
  const brN = Array.isArray(br) ? br.length : Number(br);
  if (br !== undefined && Number.isFinite(brN)) facts.push([brN ? `${brN} broken image${brN > 1 ? 's' : ''}` : 'No broken images', brN > 0]);
  return facts;
}

const baNote = (d) => String(d ?? '').replace(/^\s*(before|after)\b[\s:·—-]*/i, '').replace(/^\((.*)\)$/, '$1').trim();

function devicesHtml(rec, print) {
  const res07 = (rec.results ?? []).find((r) => r.id === 'RES-07');
  const res09 = (rec.results ?? []).find((r) => r.id === 'RES-09');
  const rows = comboRows(res07?.data);
  const evShots = (res07?.evidence ?? []).filter((e) => e.screenshot);
  const cards = [];
  const used = new Set();
  const rowLabel = (row) => {
    const dev = pick(row, /^(device|name|label|combo|combination)$/i) ?? pick(row, /device|label/i) ?? '';
    const br = pick(row, /browser|engine/i) ?? '';
    return [dev, br].filter(Boolean).join(' · ');
  };
  // evidence first (one screenshot per combination), matched to a data row by label
  for (const e of evShots) {
    const ne = norm(e.detail);
    const row = rows.find((r, i) => !used.has(i) && (() => {
      const shot = pick(r, /screenshot|shot|file|image$/i);
      if (typeof shot === 'string' && shot === e.screenshot) return true;
      const dev = norm(pick(r, /device|name|label/i));
      const br = norm(pick(r, /browser|engine/i));
      return dev && ne.includes(dev) && (!br || ne.includes(br) || ne.includes(br.split(' ')[0]));
    })());
    if (row) used.add(rows.indexOf(row));
    cards.push({ label: e.detail || 'Screenshot', shot: e.screenshot, row });
  }
  rows.forEach((r, i) => {
    if (used.has(i)) return;
    const shot = pick(r, /screenshot|shot|file/i);
    cards.push({ label: rowLabel(r) || `Combination ${i + 1}`, shot: typeof shot === 'string' ? shot : undefined, row: r });
  });

  const ba = (res09?.evidence ?? []).filter((e) => e.screenshot);
  if (!cards.length && !ba.length) return '';

  const groups = ['Phone', 'Tablet', 'Desktop'].map((g) => ({ g, items: cards.filter((c) => deviceGroup(c.label, c.row) === g) })).filter((x) => x.items.length);
  const img = (name, cap, alt) => {
    const src = fileUrl(rec.id, name);
    return print ? `<img src="${esc(src)}" alt="" loading="eager">`
      : `<button type="button" class="thumb" data-lightbox="${esc(src)}" data-caption="${esc(cap)}"><img src="${esc(src)}" alt="${esc(alt)}" loading="lazy"></button>`;
  };
  const groupHtml = groups.map(({ g, items }) => `<div class="dev-group"><h3>${g}${items.length > 1 ? 's' : ''}</h3>
    <ul class="dev-grid">${items.map((c) => {
      const st = c.row ? rowStatus(c.row) : (res07?.status === 'fail' ? 'warn' : res07?.status === 'pass' ? 'pass' : null);
      const facts = rowFacts(c.row);
      return `<li class="dev-card ${g.toLowerCase()}">
        ${c.shot ? img(c.shot, c.label, `Screenshot on ${c.label}`) : '<div class="thumb none" aria-hidden="true">No screenshot</div>'}
        <div class="dev-title"><span>${esc(c.label)}</span>${st ? statusPill(st) : ''}</div>
        ${facts.length ? `<ul class="dev-facts">${facts.map(([t, bad]) => `<li class="${bad ? 'bad' : ''}">${bad ? '✗' : '✓'} ${esc(t)}</li>`).join('')}</ul>` : ''}
      </li>`;
    }).join('')}</ul></div>`).join('');

  let baHtml = '';
  if (ba.length) {
    const before = ba.filter((e) => /before|previous|last|old|baseline/i.test(e.detail ?? ''));
    const after = ba.filter((e) => /after|now|current|new|latest/i.test(e.detail ?? ''));
    const pairs = [];
    if (before.length && after.length) for (let i = 0; i < Math.max(before.length, after.length); i++) pairs.push([before[i], after[i]]);
    else for (let i = 0; i < ba.length; i += 2) pairs.push([ba[i], ba[i + 1]]);
    baHtml = `<div class="dev-group"><h3>Changes since the last check ${statusPill(res09.status)}</h3>
      <p class="res-msg">${esc(res09.message)}</p>
      ${pairs.map(([b, a]) => `<div class="ba">
        ${[['Before', b], ['After', a]].map(([t, e]) => (e ? `<figure><figcaption>${t}${baNote(e.detail) ? `<span class="muted"> · ${esc(baNote(e.detail))}</span>` : ''}</figcaption>${img(e.screenshot, `${t}: ${e.detail ?? ''}`, `${t}: ${e.detail ?? ''}`)}</figure>` : '<div></div>')).join('')}
      </div>`).join('')}</div>`;
  }

  return `<section class="card pad devices" aria-labelledby="devices-h">
    <h2 id="devices-h" class="h-section">Browsers &amp; devices ${res07 ? statusPill(res07.status) : ''}</h2>
    ${res07 ? `<p class="res-msg">${esc(res07.message)}</p>` : ''}
    ${groupHtml}${baHtml}
  </section>`;
}

/** Fill "what changed since the last scan" by comparing with the previous finished scan of the same address. */
async function fillChanges(root, rec) {
  const slot = root.querySelector('[data-slot="changes"]');
  if (!slot) return;
  try {
    const list = await api('/api/scans');
    const prev = list.filter((s) => s.id !== rec.id && s.url === rec.url && s.state === 'done' && s.createdAt < rec.createdAt)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (!prev) { slot.textContent = 'First scan of this address: nothing to compare with yet.'; return; }
    const old = await api(`/api/scans/${encodeURIComponent(prev.id)}`);
    const oldProblems = new Set((old.results ?? []).filter(isProblem).map((r) => r.id));
    const nowProblems = new Set((rec.results ?? []).filter(isProblem).map((r) => r.id));
    const nowPass = new Set((rec.results ?? []).filter((r) => r.status === 'pass').map((r) => r.id));
    const fixed = [...oldProblems].filter((id) => nowPass.has(id)).length;
    const added = [...nowProblems].filter((id) => !oldProblems.has(id)).length;
    const scoreTxt = old.summary?.score != null && rec.summary?.score != null
      ? ` Score ${old.summary.score} → ${rec.summary.score}.` : '';
    slot.innerHTML = `Since the scan on <a href="#/scan/${esc(prev.id)}">${esc(fmtDate(prev.createdAt))}</a>: <b>${fixed}</b> fixed, <b>${added}</b> new problem${added === 1 ? '' : 's'}.${esc(scoreTxt)}`;
  } catch {
    slot.textContent = '';
  }
}

// ---------- main ----------

/**
 * Render a finished scan into `root`.
 * opts: { view: 'pm'|'qa'|'dev', print: boolean, onView(key), onRescan(), openLightbox(src, caption, trigger) }
 */
export function renderReport(root, rec, opts = {}) {
  const print = !!opts.print;
  const results = rec.results ?? [];
  const scanId = rec.id;
  const ticks = loadTicks(scanId);

  if (print) {
    const shown = results.filter((r) => !HIDDEN_BY_DEFAULT.has(r.status));
    const hidden = results.length - shown.length;
    root.innerHTML = `${headerHtml(rec, true)}${categoriesHtml(rec)}${pmHtml(rec)}
      <div class="page-break"></div>
      <h2 class="h-section print-title">Full checklist (QA view)</h2>
      ${hidden ? `<p class="muted">${hidden} checks not run or not applicable are left out; see the JSON or CSV export.</p>` : ''}
      ${groupedHtml(shown, 'qa', scanId, true)}
      ${manualHtml(shown, 'qa', scanId, true, new Set())}
      ${devicesHtml(rec, true)}
      ${pagesHtml(rec, true)}`;
    return fillChanges(root, rec);
  }

  const view = VIEWS.some((v) => v.key === opts.view) ? opts.view : 'pm';
  const tabs = VIEWS.map((v) => `<button type="button" role="tab" id="tab-${v.key}" aria-controls="panel" aria-selected="${v.key === view}" tabindex="${v.key === view ? 0 : -1}" data-view="${v.key}">${esc(v.label)}<span>${esc(v.hint)}</span></button>`).join('');

  let body;
  if (view === 'pm') body = pmHtml(rec);
  else {
    body = `${view === 'dev' ? devExtrasHtml(rec) : ''}
      <section aria-labelledby="all-h"><h2 id="all-h" class="h-section">All checks</h2>
      ${filtersHtml(results)}
      ${view === 'dev' ? '<p class="btns"><button type="button" class="btn small" data-action="expand">Open all technical details</button> <button type="button" class="btn small" data-action="collapse">Close all</button></p>' : ''}
      <div data-slot="list"></div>
      <div data-slot="manual"></div></section>`;
  }

  root.innerHTML = `${headerHtml(rec, false)}${categoriesHtml(rec)}
    <div class="view-tabs" role="tablist" aria-label="Report view">${tabs}</div>
    <div id="panel" role="tabpanel" aria-labelledby="tab-${view}" class="panel">${body}</div>
    ${devicesHtml(rec, false)}
    ${pagesHtml(rec, false)}`;

  // view tabs (arrow keys move between tabs)
  const tabEls = [...root.querySelectorAll('[role="tab"]')];
  tabEls.forEach((t, i) => {
    t.addEventListener('click', () => opts.onView?.(t.dataset.view));
    t.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      const next = tabEls[(i + d + tabEls.length) % tabEls.length];
      next.focus();
      opts.onView?.(next.dataset.view, true);
    });
  });

  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-lightbox],[data-action]');
    if (!t) return;
    if (t.dataset.lightbox) opts.openLightbox?.(t.dataset.lightbox, t.dataset.caption, t);
    else if (t.dataset.action === 'rescan') opts.onRescan?.(t);
    else if (t.dataset.action === 'expand' || t.dataset.action === 'collapse') {
      root.querySelectorAll('details.tech').forEach((d) => { d.open = t.dataset.action === 'expand'; });
    }
  });
  root.addEventListener('change', (e) => {
    const k = e.target.dataset?.tick;
    if (!k) return;
    if (e.target.checked) ticks.add(k); else ticks.delete(k);
    try { localStorage.setItem(ticksKey(scanId), JSON.stringify([...ticks])); } catch { /* storage full / blocked */ }
  });

  if (view !== 'pm') {
    const f = { q: '', status: '', severity: '', fixBy: '', who: '', showHidden: false };
    const list = root.querySelector('[data-slot="list"]');
    const manual = root.querySelector('[data-slot="manual"]');
    const count = root.querySelector('[data-slot="count"]');
    const draw = () => {
      const shown = filterResults(results, f);
      list.innerHTML = groupedHtml(shown, view, scanId, false);
      manual.innerHTML = manualHtml(shown, view, scanId, false, ticks);
      if (view === 'dev') list.querySelectorAll('details.tech').forEach((d) => { d.open = false; });
      count.textContent = `Showing ${shown.length} of ${results.length} checks.`;
    };
    const bind = (id, key, ev = 'change', val = (el) => el.value) => {
      const el = root.querySelector(`#${id}`);
      el.addEventListener(ev, () => { f[key] = val(el); draw(); });
    };
    bind('f-q', 'q', 'input');
    bind('f-status', 'status');
    bind('f-sev', 'severity');
    bind('f-fix', 'fixBy');
    bind('f-who', 'who');
    bind('f-hidden', 'showHidden', 'change', (el) => el.checked);
    draw();
  } else {
    fillChanges(root, rec);
  }
  return Promise.resolve();
}
