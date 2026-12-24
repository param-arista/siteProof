// The report screen: summary card, "Fix these first", score by area, the full checklist
// (Summary · QA checklist · Developer), browsers & devices, pages checked, exports.
// Also used in print mode (report.html?id=…&print=1) for the PDF export.
// Styles live in /css/report.css (loaded on demand below if the page didn't link it).
import { esc, api, fmtDate, hostOf, pathOf, fileUrl } from './util.js';
import { platformName, ENVIRONMENT, manualSteps, ALWAYS_MANUAL, GLOSSARY } from './labels.js';

// ---------- words, icons, ordering ----------

/** Every status in plain words, with an icon shape (never colour alone) and a tone for colour. */
const ST = {
  fail: { label: 'Failed', icon: 'x', tone: 'bad', order: 0 },
  error: { label: "Couldn't test", icon: 'slash', tone: 'blocked', order: 1, hint: 'The check itself crashed: a SiteProof problem, not a problem with the site.' },
  warn: { label: 'Needs attention', icon: 'alert', tone: 'warn', order: 2 },
  blocked: { label: "Couldn't test", icon: 'slash', tone: 'blocked', order: 3, hint: 'Bot protection, a captcha, a login or a missing page stopped the check.' },
  manual: { label: 'Check by hand', icon: 'eye', tone: 'manual', order: 4, hint: 'A person needs to look at this.' },
  info: { label: 'For information', icon: 'info', tone: 'info', order: 5, hint: 'Recorded for reference; no pass or fail.' },
  pass: { label: 'Passed', icon: 'check', tone: 'good', order: 6 },
  platform_managed: { label: 'Platform handles this', icon: 'shield', tone: 'platform', order: 7, hint: 'The hosting platform controls this; the site owner can’t change it.' },
  na: { label: "Doesn't apply", icon: 'minus', tone: 'grey', order: 8 },
  not_run: { label: 'Not checked', icon: 'dots', tone: 'grey', order: 9, hint: 'Not in this release yet, or needs a server key that isn’t set.' },
};
const stInfo = (s) => ST[s] ?? { label: String(s ?? ''), icon: 'info', tone: 'grey', order: 9 };

const SEV = {
  C: { label: 'Critical', order: 0 },
  H: { label: 'High priority', order: 1 },
  M: { label: 'Medium', order: 2 },
  L: { label: 'Low', order: 3 },
  I: { label: 'For information', order: 4 },
};
const EFFORT = { Quick: { label: 'Quick fix', order: 0 }, Medium: { label: 'Medium job', order: 1 }, Big: { label: 'Big job', order: 2 } };

/** Friendly area names and why each matters, by checklist section number. */
const AREA = {
  0: { name: 'About the site', why: 'What SiteProof found out about the site before checking it.' },
  1: { name: 'Site availability', why: 'Whether visitors and Google can reach every page.' },
  2: { name: 'Security', why: 'Keeps visitors’ data safe and protects their trust.' },
  3: { name: 'SEO (Google)', why: 'Affects how the site shows up in Google search results.' },
  4: { name: 'Speed', why: 'Slow pages lose visitors and sales, and rank lower in Google.' },
  5: { name: 'Accessibility', why: 'Some visitors can’t use the site, and it is a legal risk in many countries.' },
  6: { name: 'Content & forms', why: 'Visitors hit broken links, mistakes or forms that don’t work.' },
  7: { name: 'Mobile & browsers', why: 'Visitors on phones, tablets or other browsers see problems.' },
  8: { name: 'Tracking & privacy', why: 'Affects analytics accuracy and privacy rules (cookies, consent).' },
  9: { name: 'Online store', why: 'Affects whether people can find, choose and buy products.' },
  10: { name: 'Platform extras', why: 'Platform-specific setup that affects the whole site.' },
};

const VIEWS = [
  { key: 'pm', label: 'Summary' },
  { key: 'qa', label: 'QA checklist' },
  { key: 'dev', label: 'Developer' },
];
const SKIPPED = new Set(['not_run', 'na']);
const TOP_VISIBLE = 5;

const sevOrder = (r) => SEV[r.severity]?.order ?? 9;
const effOrder = (r) => EFFORT[r.meta?.effort]?.order ?? 3;
const statusOrder = (r) => stInfo(r.status).order;
const shortSection = (name) => String(name ?? '').replace(/\s*\(.*\)\s*$/, '');
const plainHead = (r) => r.meta?.plain || r.meta?.check || r.id;
const isProblem = (r) => r.status === 'fail' || r.status === 'warn';
const isUrgent = (r) => isProblem(r) && (r.severity === 'C' || r.severity === 'H');
const secKey = (r) => String(r.meta?.section ?? '?');
const areaName = (sec, fallback) => AREA[sec]?.name ?? (shortSection(fallback) || 'Other');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Rank problems: severity, then effort (quick wins first), then fail before warn. */
export function rankIssues(results) {
  return results.filter(isProblem).sort((a, b) =>
    sevOrder(a) - sevOrder(b) || effOrder(a) - effOrder(b) || (a.status === 'fail' ? 0 : 1) - (b.status === 'fail' ? 0 : 1));
}

const GLOSS_RE = new RegExp(`\\b(${Object.keys(GLOSSARY).join('|')})\\b`, 'g');
/** Escape text and add hover explanations to technical words. */
function gloss(text) {
  return esc(text).replace(GLOSS_RE, (m) => `<abbr title="${esc(GLOSSARY[m])}">${m}</abbr>`);
}

const ICON = {
  check: '<path d="M3.5 8.5l3 3 6-7"/>',
  x: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
  alert: '<path d="M8 2.2l6.2 11.3H1.8z"/><path d="M8 6.8v3.2M8 12.1v.01"/>',
  eye: '<path d="M1.4 8S3.9 3.6 8 3.6 14.6 8 14.6 8 12.1 12.4 8 12.4 1.4 8 1.4 8z"/><circle cx="8" cy="8" r="2"/>',
  slash: '<circle cx="8" cy="8" r="6"/><path d="M3.8 12.2l8.4-8.4"/>',
  info: '<circle cx="8" cy="8" r="6"/><path d="M8 7.4v3.6M8 5v.01"/>',
  shield: '<path d="M8 1.8l5 2v4c0 3-2.2 5.2-5 6.4-2.8-1.2-5-3.4-5-6.4v-4z"/><path d="M5.8 8l1.6 1.6 2.8-3"/>',
  minus: '<circle cx="8" cy="8" r="6"/><path d="M5.4 8h5.2"/>',
  dots: '<path d="M4 8h.01M8 8h.01M12 8h.01"/>',
  chevron: '<path d="M6 3.5L10.5 8 6 12.5"/>',
  download: '<path d="M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10"/>',
  refresh: '<path d="M13 5.5A5.5 5.5 0 103.6 11"/><path d="M13 2.5v3h-3"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5l3 3"/>',
  arrow: '<path d="M3 8h10M9 4l4 4-4 4"/>',
  phone: '<rect x="4.5" y="1.5" width="7" height="13" rx="1.5"/><path d="M7.5 12.5h1"/>',
  tablet: '<rect x="2.5" y="2" width="11" height="12" rx="1.5"/><path d="M7.5 12h1"/>',
  desktop: '<rect x="1.5" y="2.5" width="13" height="8.5" rx="1"/><path d="M6 14h4M8 11v3"/>',
  zoom: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5l3 3M5 7h4M7 5v4"/>',
};
const icon = (name, cls = '') => `<svg class="rp-ic${cls ? ` ${cls}` : ''}" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICON[name] ?? ''}</svg>`;

/** Status badge: icon + plain words, coloured by tone. */
function stBadge(status, extra = '') {
  const s = stInfo(status);
  return `<span class="rp-st rp-t-${s.tone}${extra ? ` ${extra}` : ''}"${s.hint ? ` title="${esc(s.hint)}"` : ''}>${icon(s.icon)}<span>${esc(s.label)}</span></span>`;
}
const chip = (text, cls = '') => (text ? `<span class="rp-chip${cls ? ` ${cls}` : ''}">${esc(text)}</span>` : '');
const sevChip = (sev) => (SEV[sev] ? chip(SEV[sev].label, `rp-sev rp-sev-${esc(sev)}`) : '');
const whoChip = (who) => (who && who !== '—' ? `<span class="rp-chip rp-who"><span class="rp-chip-k">Fix by</span> ${esc(who)}</span>` : '');
const effortChip = (e) => (EFFORT[e] ? chip(EFFORT[e].label, `rp-eff rp-eff-${esc(e)}`) : '');

// ---------- small pieces ----------

const screenshotsOf = (r) => (r.evidence ?? []).filter((e) => e.screenshot);

function thumbButton(scanId, name, caption, alt, cls = 'rp-shot', thumbName) {
  const src = fileUrl(scanId, name);
  const tsrc = thumbName ? fileUrl(scanId, thumbName) : src;
  return `<button type="button" class="${cls}" data-lightbox="${esc(src)}" data-caption="${esc(caption)}">
    <img src="${esc(tsrc)}" alt="${esc(alt)}" loading="lazy" decoding="async"><span class="rp-zoom" aria-hidden="true">${icon('zoom')}</span><span class="sr-only">Open larger</span></button>`;
}

function shotsHtml(r, scanId, print, limit = 6) {
  const shots = screenshotsOf(r);
  if (!shots.length) return '';
  const shown = shots.slice(0, limit);
  const more = shots.length - shown.length;
  const items = shown.map((e) => {
    const cap = e.detail || plainHead(r);
    if (print) return `<figure><img src="${esc(fileUrl(scanId, e.screenshot))}" alt="" loading="eager"><figcaption>${esc(cap)}</figcaption></figure>`;
    return thumbButton(scanId, e.screenshot, cap, `Screenshot: ${cap}`);
  }).join('');
  return `<div class="rp-block"><h4 class="rp-k">Screenshots</h4><div class="rp-shots">${items}</div>
    ${more > 0 ? `<p class="rp-muted rp-small">${plural(more, 'more screenshot')} in ${r.id === 'RES-07' ? 'Browsers &amp; devices below' : 'the JSON export'}.</p>` : ''}</div>`;
}

function stepsHtml(r) {
  const m = manualSteps(r);
  if (!m) return '';
  return `<div class="rp-steps"><p class="rp-steps-h">How to check by hand <span class="rp-muted">· ${esc(m.who)}</span></p>
    <ol>${m.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div>`;
}

function pagesAffectedHtml(r, mode) {
  const urls = [...new Set((r.evidence ?? []).map((e) => e.url).filter(Boolean))];
  if (!urls.length) return '';
  const shown = urls.slice(0, 8);
  return `<div class="rp-block"><h4 class="rp-k">${urls.length === 1 ? 'Page' : `Pages affected (${urls.length})`}</h4>
    <ul class="rp-pages-list">${shown.map((u) => `<li><a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(mode === 'dev' ? u : pathOf(u))}<span class="sr-only"> (opens in a new tab)</span></a></li>`).join('')}</ul>
    ${urls.length > shown.length ? `<p class="rp-muted rp-small">and ${urls.length - shown.length} more.</p>` : ''}</div>`;
}

function findingsHtml(r, limit = 8) {
  const ev = (r.evidence ?? []).filter((e) => e.detail);
  if (!ev.length) return '';
  const shown = ev.slice(0, limit);
  return `<div class="rp-block"><h4 class="rp-k">What we found</h4>
    <ul class="rp-findings">${shown.map((e) => `<li>${gloss(e.detail)}${e.url ? ` <span class="rp-muted">· ${esc(pathOf(e.url))}</span>` : ''}</li>`).join('')}</ul>
    ${ev.length > shown.length ? `<p class="rp-muted rp-small">${plural(ev.length - shown.length, 'more finding')} in the technical details and the CSV export.</p>` : ''}</div>`;
}

function techInner(r) {
  const m = r.meta ?? {};
  const ev = r.evidence ?? [];
  const rows = [
    ['Check ID', `<code>${esc(r.id)}</code>`],
    ['Check', esc(m.check)],
    m.rule ? ['Rule', gloss(m.rule)] : null,
    m.wcag ? ['WCAG', gloss(m.wcag)] : null,
    ['Automation', esc({ A: 'Fully automatic', P: 'Automatic flag, a person confirms', M: 'Manual' }[m.auto] ?? m.auto ?? '—')],
    m.applies?.length ? ['Applies to', esc(m.applies.join(', '))] : null,
    ['Status code', `<code>${esc(r.status)}</code>`],
  ].filter(Boolean);
  const evList = ev.length ? `<h5 class="rp-k">Evidence (${ev.length})</h5><ol class="rp-ev">${ev.map((e) => `<li>
      <span>${gloss(e.detail)}</span>
      ${e.url ? `<br><a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer" class="rp-url-break">${esc(e.url)}<span class="sr-only"> (opens in a new tab)</span></a>` : ''}
      ${e.selector ? `<br><span class="rp-k">Selector</span> <code>${esc(e.selector)}</code>` : ''}
      ${e.snippet ? `<pre tabindex="0"><code>${esc(e.snippet)}</code></pre>` : ''}
      ${e.screenshot ? `<br><span class="rp-k">File</span> <code>${esc(e.screenshot)}</code>` : ''}
    </li>`).join('')}</ol>` : '';
  const data = r.data ? `<details class="rp-raw"><summary>Raw data (JSON)</summary><pre tabindex="0"><code>${esc(JSON.stringify(r.data, null, 2))}</code></pre></details>` : '';
  return `<dl class="rp-kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>${evList}${data}`;
}

function techHtml(r, mode) {
  if (mode === 'dev') return `<div class="rp-tech rp-tech-open"><h4 class="rp-tech-h">Technical details</h4>${techInner(r)}</div>`;
  return `<details class="rp-tech"><summary>${icon('chevron', 'rp-chev')}Technical details <span class="rp-muted">(for developers)</span></summary><div class="rp-tech-body">${techInner(r)}</div></details>`;
}

function metaLine(r) {
  const m = r.meta ?? {};
  return `<p class="rp-chips">${sevChip(r.severity)}${whoChip(m.fixBy)}${effortChip(m.effort)}${m.whoConfirms && m.whoConfirms !== '—' ? `<span class="rp-chip"><span class="rp-chip-k">Confirmed by</span> ${esc(m.whoConfirms)}</span>` : ''}</p>`;
}

// ---------- "How to fix" (r.fix from src/core/fix-hints.ts; every value is untrusted text) ----------

const CODE_LANG = { html: 'HTML', css: 'CSS', liquid: 'Liquid', php: 'PHP', text: 'Config', http: 'HTTP header' };
const safeHref = (u) => (/^https?:\/\//i.test(String(u ?? '')) ? String(u) : '');

function whereHtml(w, print) {
  const href = safeHref(w.url);
  const loc = w.file ? `<code class="rp-where-file">${esc(w.file)}${w.line && !/line \d/.test(w.label) ? `:${esc(w.line)}` : ''}</code>` : '';
  const label = /line \d+/.test(w.label ?? '') ? `<code class="rp-where-file">${esc(w.label)}</code>` : `<span class="rp-where-label">${esc(w.label)}</span>`;
  const link = href && !print ? ` <a href="${esc(href)}" target="_blank" rel="noopener noreferrer" class="rp-where-link">${esc(pathOf(href))}<span class="sr-only"> (opens in a new tab)</span></a>`
    : href ? ` <span class="rp-muted">${esc(pathOf(href))}</span>` : '';
  return `<li>${label}${loc ? ` ${loc}` : ''}${link}${w.note ? `<span class="rp-where-note">${esc(w.note)}</span>` : ''}</li>`;
}

function codePane(title, text, print, copyable) {
  return `<div class="rp-code-pane">
    <div class="rp-code-head"><span class="rp-k">${esc(title)}</span>${copyable && !print ? `<button type="button" class="rp-copy" data-action="copy" aria-label="Copy ${esc(title.toLowerCase())}">Copy</button>` : ''}</div>
    <pre tabindex="0"><code>${esc(text)}</code></pre></div>`;
}

/** The "How to fix" block. Open in the Developer view and the PDF, collapsed elsewhere. */
function fixHtml(r, mode) {
  const f = r.fix;
  if (!f || !f.summary) return '';
  const print = mode === 'print';
  const steps = (f.steps ?? []).filter(Boolean);
  const where = (f.where ?? []).filter((w) => w && w.label);
  const code = f.code && f.code.after ? f.code : null;
  const lang = code ? (CODE_LANG[code.lang] ?? 'Code') : '';
  const body = `<p class="rp-howfix-sum">${gloss(f.summary)}</p>
    ${steps.length ? `<ol class="rp-howfix-steps">${steps.map((s) => `<li>${gloss(s)}</li>`).join('')}</ol>` : ''}
    ${where.length ? `<div class="rp-howfix-where"><h5 class="rp-k">Where</h5><ul>${where.map((w) => whereHtml(w, print)).join('')}</ul></div>` : ''}
    ${code ? `<div class="rp-howfix-code${code.before ? ' rp-howfix-ba' : ''}">
      ${code.before ? codePane(`Now (${lang})`, code.before, print, false) : ''}
      ${codePane(code.before ? `Change to (${lang})` : `Suggested ${lang}`, code.after, print, true)}
    </div>` : ''}`;
  if (print || mode === 'dev') return `<section class="rp-howfix rp-howfix-open" aria-label="How to fix"><h4 class="rp-howfix-h">How to fix</h4>${body}</section>`;
  return `<details class="rp-howfix"><summary>${icon('chevron', 'rp-chev')}How to fix <span class="rp-muted rp-howfix-peek">${esc(f.summary)}</span></summary><div class="rp-howfix-body">${body}</div></details>`;
}

/** The expanded body of an issue card or a result row. */
function detailBody(r, mode, scanId, { withMessage = true, withGoal = true } = {}) {
  const goal = withGoal && isProblem(r) && r.meta?.plain ? `<p class="rp-goal"><span class="rp-k">What good looks like</span> ${esc(r.meta.plain)}</p>` : '';
  return `${withMessage ? `<p class="rp-msg">${gloss(r.message)}</p>` : ''}
    ${goal}
    ${metaLine(r)}
    ${findingsHtml(r)}
    ${fixHtml(r, mode)}
    ${pagesAffectedHtml(r, mode)}
    ${shotsHtml(r, scanId, false)}
    ${stepsHtml(r)}
    ${techHtml(r, mode)}`;
}

/** Print version of an expanded result (no disclosures, nothing interactive). */
function printBody(r, scanId) {
  const goal = isProblem(r) && r.meta?.plain ? `<p class="rp-goal"><span class="rp-k">What good looks like</span> ${esc(r.meta.plain)}</p>` : '';
  return `${goal}${metaLine(r)}${findingsHtml(r, 5)}${fixHtml(r, 'print')}${shotsHtml(r, scanId, true, 3)}${stepsHtml(r)}`;
}

// ---------- summary card ----------

function verdictOf(score) {
  if (score === null || score === undefined) return { word: 'Not scored yet', tone: 'grey', icon: 'dots' };
  if (score >= 90) return { word: 'Good', tone: 'good', icon: 'check' };
  if (score >= 70) return { word: 'Needs work', tone: 'warn', icon: 'alert' };
  return { word: 'Poor', tone: 'bad', icon: 'x' };
}

function ringHtml(score, tone) {
  const r = 52;
  const c = +(2 * Math.PI * r).toFixed(2);
  const pct = score === null || score === undefined ? 0 : Math.max(0, Math.min(100, score)) / 100;
  return `<svg class="rp-ring rp-ring-${tone}" viewBox="0 0 120 120" role="img" aria-label="Overall score: ${score ?? 'not available'} out of 100">
    <circle cx="60" cy="60" r="${r}" class="rp-ring-bg"/>
    <circle cx="60" cy="60" r="${r}" class="rp-ring-fg" stroke-dasharray="${c}" stroke-dashoffset="${(c * (1 - pct)).toFixed(2)}" transform="rotate(-90 60 60)"/>
    <text x="60" y="62" class="rp-ring-num" text-anchor="middle">${score ?? '—'}</text>
    <text x="60" y="82" class="rp-ring-of" text-anchor="middle">out of 100</text>
  </svg>`;
}

function summarySentence(results) {
  const problems = results.filter(isProblem);
  const urgent = problems.filter(isUrgent).length;
  const manual = results.filter((r) => r.status === 'manual').length;
  let main;
  if (!problems.length) main = 'The automatic checks found <b>nothing to fix</b>.';
  else main = `We found <b>${plural(problems.length, 'thing')} to fix</b>${urgent ? `: <b class="rp-urgent">${urgent} urgent</b>` : ', none of them urgent'}.`;
  const tail = manual ? ` ${plural(manual, 'more item')} to check by hand.` : '';
  return `${main}${tail}`;
}

function summaryCardHtml(rec, print) {
  const d = rec.detection ?? {};
  const s = rec.summary ?? {};
  const results = rec.results ?? [];
  const host = hostOf(rec.url);
  const initial = (host.replace(/^www\./i, '')[0] ?? '?').toUpperCase();
  const v = verdictOf(s.score);
  const badges = [
    d.platform ? `<li class="rp-badge rp-badge-platform">${esc(platformName(d.platform) + (d.version ? ` ${d.version}` : ''))}</li>` : '',
    d.theme ? `<li class="rp-badge"><span class="rp-chip-k">Theme</span> ${esc(d.theme)}</li>` : '',
    d.storeAddress && d.storeAddress !== host ? `<li class="rp-badge"><span class="rp-chip-k">Store</span> ${esc(d.storeAddress)}</li>` : '',
    ENVIRONMENT[d.environment] ? `<li class="rp-badge">${esc(ENVIRONMENT[d.environment])}</li>` : '',
    d.isStore ? '<li class="rp-badge">Online store</li>' : '',
  ].filter(Boolean).join('');
  const pages = rec.pages?.length ?? 0;
  const actions = print ? '' : `
    <div class="rp-actions" role="group" aria-label="Download or re-run">
      <a class="rp-btn rp-btn-primary" href="/api/scans/${esc(rec.id)}/report.pdf" download>${icon('download')}Download PDF</a>
      <a class="rp-btn" href="/api/scans/${esc(rec.id)}/export.csv" download>${icon('download')}CSV <span class="sr-only">for Excel or Jira</span></a>
      <a class="rp-btn" href="/api/scans/${esc(rec.id)}/export.json" download>${icon('download')}JSON</a>
      <button type="button" class="rp-btn" data-action="rescan">${icon('refresh')}Scan again</button>
    </div>`;
  const notes = rec.notes?.length ? `<details class="rp-notes"${print ? ' open' : ''}><summary>${icon('chevron', 'rp-chev')}${plural(rec.notes.length, 'note')} about this scan</summary>
      <ul>${rec.notes.map((n) => `<li>${gloss(n)}</li>`).join('')}</ul></details>` : '';
  return `
  <section class="rp-card rp-hero" aria-labelledby="report-title">
    <div class="rp-hero-main">
      <div class="rp-site">
        <span class="rp-avatar" aria-hidden="true">${esc(initial)}</span>
        <div class="rp-site-txt">
          <p class="rp-eyebrow">Website check report</p>
          <h1 id="report-title" tabindex="-1">${esc(host)}</h1>
          <p class="rp-site-url"><a href="${esc(rec.url)}" target="_blank" rel="noopener noreferrer">${esc(rec.url)}<span class="sr-only"> (opens in a new tab)</span></a></p>
        </div>
      </div>
      ${badges ? `<ul class="rp-badges" aria-label="About the site">${badges}</ul>` : ''}
      <p class="rp-date">Checked ${esc(fmtDate(rec.finishedAt || rec.createdAt))} · ${plural(pages, 'page')}</p>
      <p class="rp-sentence">${summarySentence(results)}</p>
      <p class="rp-changes" data-slot="changes" aria-live="polite"></p>
      ${actions}
    </div>
    <div class="rp-hero-score">
      ${ringHtml(s.score, v.tone)}
      <p class="rp-verdict rp-t-${v.tone}">${icon(v.icon)}<span>${esc(v.word)}</span></p>
      <p class="rp-scale rp-muted">90+ good · 70–89 needs work · under 70 poor</p>
    </div>
    ${notes}
  </section>`;
}

// ---------- "Fix these first" ----------

function fixSummaryInner(r, i, scanId) {
  const shot = screenshotsOf(r)[0];
  const why = AREA[secKey(r)]?.why;
  return `<span class="rp-fix-num" aria-hidden="true">${i + 1}</span>
    <span class="rp-fix-main">
      <span class="rp-fix-top">${stBadge(r.status)}${sevChip(r.severity)}<span class="rp-fix-area">${esc(areaName(secKey(r), r.meta?.sectionName))}</span></span>
      <span class="rp-fix-h">${esc(r.message)}</span>
      ${why ? `<span class="rp-fix-why">${esc(why)}</span>` : ''}
      <span class="rp-chips">${whoChip(r.meta?.fixBy)}${effortChip(r.meta?.effort)}</span>
    </span>
    ${shot ? `<img class="rp-fix-thumb" src="${esc(fileUrl(scanId, shot.screenshot))}" alt="" loading="lazy" decoding="async">` : ''}`;
}

function fixFirstHtml(rec, print) {
  const all = rankIssues(rec.results ?? []);
  const idx = new Map((rec.results ?? []).map((r, i) => [r, i]));
  if (!all.length) {
    return `<section class="rp-card rp-pad" aria-labelledby="fix-h"><h2 id="fix-h" class="rp-h2">Fix these first</h2>
      <p class="rp-empty">${icon('check')} Nothing to fix from the automatic checks. Do the hand checks in the QA checklist.</p></section>`;
  }
  if (print) {
    const top = all.slice(0, 6);
    return `<section class="rp-card rp-pad rp-fixfirst" aria-labelledby="fix-h">
      <h2 id="fix-h" class="rp-h2">Fix these first <span class="rp-h2-sub">${top.length < all.length ? `top ${top.length} of ${all.length}` : plural(all.length, 'issue')} · most serious first, quick fixes before big ones</span></h2>
      <ol class="rp-fix-list rp-fix-print">${top.map((r, i) => `<li class="rp-fix rp-sevbar-${esc(r.severity)}"><div class="rp-fix-sum">${fixSummaryInner(r, i, rec.id)}</div>${r.fix?.summary ? `<p class="rp-fix-howline"><b>How to fix:</b> ${esc(r.fix.summary)}</p>` : ''}</li>`).join('')}</ol>
      <p class="rp-muted rp-small">Steps, file names and suggested code for each issue are in “All checks” below.</p>
    </section>`;
  }
  const card = (r, i) => `<li class="rp-fix rp-sevbar-${esc(r.severity)}">
      <details data-ri="${idx.get(r)}" data-kind="fix">
        <summary class="rp-fix-sum">${fixSummaryInner(r, i, rec.id)}<span class="rp-fix-open" aria-hidden="true">${icon('chevron', 'rp-chev')}</span></summary>
        <div class="rp-fix-body" data-slot="body"></div>
      </details>
    </li>`;
  const first = all.slice(0, TOP_VISIBLE);
  const rest = all.slice(TOP_VISIBLE);
  return `<section class="rp-card rp-pad rp-fixfirst" aria-labelledby="fix-h">
    <h2 id="fix-h" class="rp-h2">Fix these first</h2>
    <p class="rp-muted rp-lead">Most serious first; quick fixes before big ones. Open a card for the details and screenshots.</p>
    <ol class="rp-fix-list">${first.map(card).join('')}</ol>
    ${rest.length ? `<ol class="rp-fix-list" id="fix-more" start="${TOP_VISIBLE + 1}" hidden>${rest.map((r, i) => card(r, i + TOP_VISIBLE)).join('')}</ol>
      <button type="button" class="rp-btn rp-btn-ghost rp-more" data-action="more-issues" aria-expanded="false" aria-controls="fix-more">Show ${plural(rest.length, 'more issue')}</button>` : ''}
  </section>`;
}

// ---------- score by area ----------

function areaGroups(results) {
  const map = new Map();
  for (const r of results) {
    const k = secKey(r);
    if (!map.has(k)) map.set(k, { key: k, name: areaName(k, r.meta?.sectionName), items: [] });
    map.get(k).items.push(r);
  }
  return [...map.values()].sort((a, b) => Number(a.key) - Number(b.key));
}

function areaCounts(items) {
  const c = { pass: 0, check: 0, fail: 0, skipped: 0, other: 0 };
  for (const r of items) {
    if (r.status === 'pass') c.pass++;
    else if (r.status === 'fail') c.fail++;
    else if (r.status === 'warn' || r.status === 'manual') c.check++;
    else if (SKIPPED.has(r.status)) c.skipped++;
    else c.other++;
  }
  return c;
}

function areasHtml(rec, print) {
  const scores = new Map((rec.summary?.categories ?? []).map((c) => [String(c.section), c.score]));
  const groups = areaGroups(rec.results ?? []).filter((g) => g.key !== '0');
  const active = groups.filter((g) => g.items.some((r) => !SKIPPED.has(r.status)));
  const idle = groups.filter((g) => !active.includes(g));
  if (!active.length) return '';
  const cards = active.map((g) => {
    const score = scores.get(g.key) ?? null;
    const v = verdictOf(score);
    const c = areaCounts(g.items);
    const inner = `<span class="rp-area-top"><span class="rp-area-name">${esc(g.name)}</span>
        <span class="rp-area-score">${score === null ? '<span class="rp-muted rp-small">Not scored</span>' : `${score}<small>/100</small>`}</span></span>
      <span class="rp-bar rp-bar-${v.tone}" aria-hidden="true"><i style="width:${score ?? 0}%"></i></span>
      <span class="rp-area-counts">
        <span class="rp-cnt rp-t-good">${icon('check')}${c.pass}<span class="rp-cnt-w"> passed</span></span>
        <span class="rp-cnt rp-t-warn">${icon('alert')}${c.check}<span class="rp-cnt-w"> to check</span></span>
        <span class="rp-cnt rp-t-bad">${icon('x')}${c.fail}<span class="rp-cnt-w"> failed</span></span>
      </span>`;
    const label = `${g.name}: ${score === null ? 'not scored' : `${score} out of 100`}, ${c.pass} passed, ${c.check} to check, ${c.fail} failed`;
    return `<li class="rp-area rp-area-${v.tone}">${print ? `<div class="rp-area-in">${inner}</div>`
      : `<button type="button" class="rp-area-in" data-jump="${esc(g.key)}" aria-label="${esc(label)}. Show these checks">${inner}</button>`}</li>`;
  }).join('');
  return `<section class="rp-areas" aria-labelledby="areas-h">
    <h2 id="areas-h" class="rp-h2">Score by area</h2>
    ${print ? `<p class="rp-muted rp-small">${icon('check')} passed · ${icon('alert')} to check · ${icon('x')} failed</p>` : '<p class="rp-muted rp-lead">Pick an area to see its checks.</p>'}
    <ul class="rp-area-grid">${cards}</ul>
    ${idle.length ? `<p class="rp-muted rp-small rp-idle">Not checked this time: ${idle.map((g) => esc(g.name)).join(', ')}.</p>` : ''}
  </section>`;
}

// ---------- full checklist (QA / Developer) ----------

function rowHtml(r, ri, mode) {
  const s = stInfo(r.status);
  return `<li class="rp-row rp-row-${s.tone}" id="r-${esc(r.id)}">
    <details data-ri="${ri}" data-kind="row">
      <summary class="rp-row-sum">
        ${stBadge(r.status, 'rp-st-row')}
        <span class="rp-row-txt">
          <span class="rp-row-h">${esc(plainHead(r))}${mode === 'dev' ? ` <code class="rp-rid">${esc(r.id)}</code>` : ''}</span>
          <span class="rp-row-msg">${esc(r.message)}</span>
        </span>
        ${icon('chevron', 'rp-chev')}
      </summary>
      <div class="rp-row-body" data-slot="body"></div>
    </details>
  </li>`;
}

function filterResults(results, f) {
  const q = f.q.trim().toLowerCase();
  return results.filter((r) => {
    if (!f.showSkipped && SKIPPED.has(r.status)) return false;
    if (f.status && r.status !== f.status) return false;
    if (q) {
      const hay = [r.id, r.message, r.meta?.plain, r.meta?.check, r.meta?.sectionName, r.meta?.rule, areaName(secKey(r), ''),
        ...(r.evidence ?? []).map((e) => `${e.detail} ${e.url ?? ''}`)].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function groupsHtml(shown, results, mode, openAll) {
  const idx = new Map(results.map((r, i) => [r, i]));
  const list = shown.filter((r) => r.status !== 'manual');
  const groups = areaGroups(list);
  if (!groups.length) return '<p class="rp-empty">No checks match. Try another filter or clear the search.</p>';
  return groups.map((g) => {
    g.items.sort((a, b) => statusOrder(a) - statusOrder(b) || sevOrder(a) - sevOrder(b));
    const c = areaCounts(g.items);
    const mini = [
      c.fail ? `<span class="rp-cnt rp-t-bad">${icon('x')}${c.fail}<span class="sr-only"> failed</span></span>` : '',
      c.check ? `<span class="rp-cnt rp-t-warn">${icon('alert')}${c.check}<span class="sr-only"> need attention</span></span>` : '',
      c.pass ? `<span class="rp-cnt rp-t-good">${icon('check')}${c.pass}<span class="sr-only"> passed</span></span>` : '',
    ].join('');
    return `<section class="rp-group" id="area-${esc(g.key)}" aria-label="${esc(g.name)}">
      <details${openAll ? ' open' : ''} data-group="${esc(g.key)}">
        <summary class="rp-group-sum">${icon('chevron', 'rp-chev')}<span class="rp-group-name">${esc(g.name)}</span>
          <span class="rp-group-n rp-muted">${plural(g.items.length, 'check')}</span><span class="rp-group-mini">${mini}</span></summary>
        <ul class="rp-rows">${g.items.map((r) => rowHtml(r, idx.get(r), mode)).join('')}</ul>
      </details>
    </section>`;
  }).join('');
}

function ticksKey(id) { return `sp_ticks_${id}`; }
function loadTicks(id) {
  try { return new Set(JSON.parse(localStorage.getItem(ticksKey(id)) ?? '[]')); } catch { return new Set(); }
}

function manualHtml(shown, mode, scanId, print, ticks) {
  const manual = shown.filter((r) => r.status === 'manual');
  const total = manual.length + ALWAYS_MANUAL.length;
  const done = manual.filter((r) => ticks.has(r.id)).length + ALWAYS_MANUAL.filter((_, i) => ticks.has(`always-${i}`)).length;
  const tick = (key, label) => (print
    ? `<span class="rp-box" aria-hidden="true"></span><span>${label}</span>`
    : `<input type="checkbox" id="tick-${esc(key)}" data-tick="${esc(key)}" ${ticks.has(key) ? 'checked' : ''}><label for="tick-${esc(key)}">${label}</label>`);
  const items = manual.map((r) => `<li class="rp-mitem">
      <div class="rp-tick">${tick(r.id, `<b>${esc(plainHead(r))}</b>${mode === 'dev' ? ` <code class="rp-rid">${esc(r.id)}</code>` : ''}`)}</div>
      <div class="rp-mitem-body">
        <p class="rp-msg">${gloss(r.message)}</p>
        <p class="rp-chips">${sevChip(r.severity)}${r.meta?.whoConfirms && r.meta.whoConfirms !== '—' ? `<span class="rp-chip"><span class="rp-chip-k">Who checks</span> ${esc(r.meta.whoConfirms)}</span>` : ''}</p>
        ${stepsHtml(r)}
        ${shotsHtml(r, scanId, print, print ? 2 : 6)}
        ${!print && mode === 'dev' ? techHtml(r, 'qa') : ''}
      </div>
    </li>`).join('');
  const always = ALWAYS_MANUAL.map((t, i) => `<li class="rp-tick">${tick(`always-${i}`, esc(t))}</li>`).join('');
  return `<section class="rp-card rp-pad rp-manual" aria-labelledby="manual-h">
    <h2 id="manual-h" class="rp-h2">Check by hand ${print ? `<span class="rp-h2-sub">${plural(manual.length, 'item')} for this site</span>` : `<span class="rp-h2-sub" data-slot="tick-count">${done} of ${total} done</span>`}</h2>
    <p class="rp-muted rp-lead">These need a person. Tick them off as you go${print ? '' : ' (ticks are saved on this browser only)'}.</p>
    ${items ? `<ol class="rp-manual-list">${items}</ol>` : '<p class="rp-empty">No hand checks match.</p>'}
    <h3 class="rp-h3">What a website address alone can't check</h3>
    <ul class="rp-always">${always}</ul>
  </section>`;
}

function detectionHtml(rec) {
  const d = rec.detection ?? {};
  const list = (t, arr) => `<dt>${esc(t)}</dt><dd>${arr?.length ? arr.map((x) => `<code>${esc(x)}</code>`).join(' ') : '—'}</dd>`;
  return `<section class="rp-card rp-pad" aria-labelledby="det-h">
    <h2 id="det-h" class="rp-h2">Detection</h2>
    <dl class="rp-kv">
      <dt>Platform</dt><dd><code>${esc(d.platform ?? '—')}</code>${d.version ? ` <code>${esc(d.version)}</code>` : ''}</dd>
      <dt>Theme</dt><dd>${esc(d.theme ?? '—')}</dd>
      ${d.storeAddress ? `<dt>Store address</dt><dd><code>${esc(d.storeAddress)}</code></dd>` : ''}
      <dt>Environment</dt><dd><code>${esc(d.environment ?? '—')}</code></dd>
      ${list('Plugins / apps', d.plugins)}${list('Front end', d.frontEnd)}${list('Hosting', d.hosting)}${list('Signals', d.signals)}
      <dt>Scan ID</dt><dd><code>${esc(rec.id)}</code></dd>
      <dt>Raw data</dt><dd><a href="/api/scans/${esc(rec.id)}" target="_blank" rel="noopener noreferrer">/api/scans/${esc(rec.id)}<span class="sr-only"> (opens in a new tab)</span></a></dd>
    </dl>
  </section>`;
}

const CHIPS = [
  { key: '', label: 'All' },
  { key: 'fail', label: 'Failed' },
  { key: 'warn', label: 'Needs attention' },
  { key: 'manual', label: 'Check by hand' },
  { key: 'pass', label: 'Passed' },
];

function checklistHtml(results) {
  const visible = results.filter((r) => !SKIPPED.has(r.status));
  const n = (k) => (k ? visible.filter((r) => r.status === k).length : visible.length);
  const skipped = results.length - visible.length;
  return `<section class="rp-checklist" aria-labelledby="all-h">
    <h2 id="all-h" class="rp-h2">All checks</h2>
    <div class="rp-filters">
      <div class="rp-chiprow" role="group" aria-label="Show">
        ${CHIPS.map((c) => `<button type="button" class="rp-fchip" data-filter="${c.key}" aria-pressed="${c.key === '' ? 'true' : 'false'}">${c.key ? icon(stInfo(c.key).icon) : ''}${esc(c.label)} <span class="rp-fchip-n">${n(c.key)}</span></button>`).join('')}
      </div>
      <div class="rp-search">
        <label for="f-q" class="sr-only">Search the checks</label>
        ${icon('search', 'rp-search-ic')}
        <input id="f-q" type="search" placeholder="Search: words, page, check ID…" autocomplete="off">
      </div>
    </div>
    <div class="rp-listbar">
      <p class="rp-muted rp-small" aria-live="polite" data-slot="count"></p>
      <div class="rp-listbar-btns">
        ${skipped ? `<button type="button" class="rp-link" data-action="skipped" aria-pressed="false">Show ${plural(skipped, 'skipped check')}</button>` : ''}
        <button type="button" class="rp-link" data-action="expand">Open all</button>
        <button type="button" class="rp-link" data-action="collapse">Close all</button>
      </div>
    </div>
    <div data-slot="list"></div>
    <div data-slot="manual"></div>
  </section>`;
}

// ---------- print checklist ----------

function printChecklistHtml(results, scanId) {
  const shown = results.filter((r) => !SKIPPED.has(r.status));
  const hidden = results.length - shown.length;
  const groups = areaGroups(shown.filter((r) => r.status !== 'manual'));
  const body = groups.map((g) => {
    g.items.sort((a, b) => statusOrder(a) - statusOrder(b) || sevOrder(a) - sevOrder(b));
    const c = areaCounts(g.items);
    return `<section class="rp-pgroup">
      <h3 class="rp-pgroup-h">${esc(g.name)} <span class="rp-muted">· ${c.pass} passed · ${c.check} to check · ${c.fail} failed</span></h3>
      <ul class="rp-rows">${g.items.map((r) => {
        const s = stInfo(r.status);
        return `<li class="rp-row rp-row-${s.tone} rp-prow${isProblem(r) ? ' rp-prow-open' : ''}">
          <div class="rp-row-sum">${stBadge(r.status, 'rp-st-row')}<span class="rp-row-txt"><span class="rp-row-h">${esc(plainHead(r))}</span><span class="rp-row-msg">${gloss(r.message)}</span></span></div>
          ${isProblem(r) ? `<div class="rp-row-body">${printBody(r, scanId)}</div>` : ''}
        </li>`;
      }).join('')}</ul>
    </section>`;
  }).join('');
  return `<section class="rp-checklist" aria-labelledby="all-h">
    <h2 id="all-h" class="rp-h2">All checks</h2>
    ${hidden ? `<p class="rp-muted rp-small">${plural(hidden, 'check')} not checked or not applicable are left out; see the CSV or JSON export.</p>` : ''}
    ${body}
  </section>`;
}

// ---------- pages checked ----------

function pagesHtml(rec, print) {
  const pages = rec.pages ?? [];
  if (!pages.length) return '';
  const KIND = { home: 'Home page', category: 'Category', product: 'Product', blog: 'Blog', contact: 'Contact', cart: 'Cart', checkout: 'Checkout', other: 'Page' };
  return `<section class="rp-card rp-pad rp-pagesec" aria-labelledby="pages-h">
    <h2 id="pages-h" class="rp-h2">Pages checked <span class="rp-h2-sub">${pages.length}</span></h2>
    <ul class="rp-page-grid">${pages.map((p) => {
      const src = p.screenshot ? fileUrl(rec.id, p.screenshot) : '';
      const thumb = src
        ? (print ? `<img class="rp-pthumb" src="${esc(src)}" alt="" loading="eager">`
          : thumbButton(rec.id, p.screenshot, p.url, `Screenshot of ${pathOf(p.url)}`, 'rp-thumb rp-pthumb'))
        : '<div class="rp-thumb rp-pthumb rp-none" aria-hidden="true">No screenshot</div>';
      const ok = p.status >= 200 && p.status < 400;
      return `<li class="rp-page">${thumb}
        <span class="rp-page-kind">${esc(KIND[p.kind] ?? p.kind ?? 'Page')}</span>
        <a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" class="rp-page-path">${esc(pathOf(p.url))}<span class="sr-only"> (opens in a new tab)</span></a>
        <span class="rp-small ${ok ? 'rp-muted' : 'rp-bad-text'}">${p.status ? (ok ? 'Opened fine' : `Error (HTTP ${esc(p.status)})`) : 'No answer'}</span></li>`;
    }).join('')}</ul>
  </section>`;
}

// ---------- Browsers & devices (RES-07 matrix, RES-09 before / after) ----------
// Rendered generically: the field names in RES-07's data may vary, so values are found by key pattern.

function pick(obj, re) {
  if (!obj || typeof obj !== 'object') return undefined;
  const k = Object.keys(obj).find((key) => re.test(key));
  return k === undefined ? undefined : obj[k];
}
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function comboRows(data) {
  if (Array.isArray(data)) return data.filter((x) => x && typeof x === 'object');
  if (!data || typeof data !== 'object') return [];
  for (const v of Object.values(data)) if (Array.isArray(v) && v.some((x) => x && typeof x === 'object')) return v.filter((x) => x && typeof x === 'object');
  return [];
}

function deviceGroup(label, row) {
  const dev = String(row?.device ?? '').toLowerCase();
  if (dev === 'phone' || dev === 'mobile') return 'Phone';
  if (dev === 'tablet') return 'Tablet';
  if (dev === 'desktop') return 'Desktop';
  const s = `${label} ${dev} ${pick(row, /type|form|class|category|group/i) ?? ''}`.toLowerCase();
  if (/ipad|tablet|\btab\b|galaxy tab|surface/.test(s)) return 'Tablet';
  if (/iphone|pixel|galaxy|android|phone|mobile|moto|oneplus/.test(s)) return 'Phone';
  return 'Desktop';
}

const truthy = (v) => v === true || v === 'yes' || (typeof v === 'number' && v > 0);
const countOf = (v) => (Array.isArray(v) ? v.length : Number(v));

function rowStatus(row) {
  const st = String(pick(row, /^(status|result|verdict)$/i) ?? '').toLowerCase();
  if (['pass', 'warn', 'fail', 'blocked', 'error'].includes(st)) return st;
  if (st === 'ok') return 'pass';
  const loaded = row.loaded ?? pick(row, /^load/i);
  const nav = row.navOk ?? pick(row, /^nav/i);
  if (loaded === false || nav === false) return 'fail';
  const errors = countOf(row.jsErrors ?? row.errors ?? 0) || 0;
  const overflow = row.overflowPx ?? row.overflow ?? pick(row, /overflow|scroll/i);
  const broken = countOf(row.brokenImages ?? pick(row, /broken/i) ?? 0) || 0;
  if (truthy(overflow) || broken > 0 || errors > 0) return 'warn';
  return 'pass';
}

function rowFacts(row) {
  if (!row) return [];
  const facts = [];
  const loaded = row.loaded ?? pick(row, /^load(ed)?$/i);
  if (loaded !== undefined) facts.push([loaded ? 'Page loaded' : "Page didn't load", !loaded]);
  const ms = row.loadMs ?? pick(row, /loadms|time/i);
  if (typeof ms === 'number' && ms > 0) facts.push([`Loaded in ${(ms / 1000).toFixed(1)} s`, ms > 8000]);
  const nav = row.navOk ?? pick(row, /^nav/i);
  if (nav !== undefined && typeof nav !== 'string') facts.push([nav ? 'Menu works' : "Menu didn't work", !nav]);
  const errV = row.jsErrors ?? row.errors ?? pick(row, /error/i);
  const errN = countOf(errV);
  if (errV !== undefined && Number.isFinite(errN)) facts.push([errN ? plural(errN, 'code error') : 'No code errors', errN > 0]);
  const ov = row.overflowPx ?? row.overflow ?? pick(row, /overflow|scroll/i);
  if (ov !== undefined) facts.push([truthy(ov) ? 'Scrolls sideways' : 'No sideways scrolling', truthy(ov)]);
  const br = row.brokenImages ?? pick(row, /broken/i);
  const brN = countOf(br);
  if (br !== undefined && Number.isFinite(brN)) facts.push([brN ? plural(brN, 'broken image') : 'No broken images', brN > 0]);
  return facts;
}

const baNote = (d) => String(d ?? '').replace(/^\s*(before|after)\b[\s:·—-]*/i, '').replace(/^\((.*)\)$/, '$1').trim();

function devicesHtml(rec, print) {
  const res07 = (rec.results ?? []).find((r) => r.id === 'RES-07');
  const res09 = (rec.results ?? []).find((r) => r.id === 'RES-09');
  const rows = comboRows(res07?.data);
  // RES-09's own thumbnails are tiny diff images; the full screenshots (lazy-loaded) look much sharper
  const thumbs = new Map();

  const cards = [];
  const pagesInRows = new Set(rows.map((r) => r.page).filter(Boolean));
  if (rows.length) {
    rows.forEach((r, i) => {
      const dev = pick(r, /^(combination|combo|label|name)$/i);
      const label = dev || [pick(r, /^device$/i), pick(r, /browser/i) ?? pick(r, /engine/i)].filter(Boolean).join(' · ') || `Combination ${i + 1}`;
      const shot = pick(r, /^(screenshot|shot|file|image)$/i);
      cards.push({ label: String(label), sub: pagesInRows.size > 1 && r.page ? (pathOf(r.page) === '/' ? 'Home page' : pathOf(r.page)) : '', shot: typeof shot === 'string' ? shot : undefined, row: r });
    });
    // rows without a screenshot field: borrow one from evidence with a matching label
    const ev = (res07?.evidence ?? []).filter((e) => e.screenshot);
    for (const c of cards) {
      if (c.shot) continue;
      const e = ev.find((x) => norm(x.detail).includes(norm(c.label)));
      if (e) c.shot = e.screenshot;
    }
  } else {
    for (const e of (res07?.evidence ?? []).filter((x) => x.screenshot)) cards.push({ label: e.detail || 'Screenshot', shot: e.screenshot, row: null });
  }

  const ba = (res09?.evidence ?? []).filter((e) => e.screenshot);
  if (!cards.length && !ba.length) return '';

  const img = (name, cap, alt, cls) => (print
    ? `<img class="${cls}" src="${esc(fileUrl(rec.id, thumbs.get(name) ?? name))}" alt="" loading="eager">`
    : thumbButton(rec.id, name, cap, alt, `rp-thumb ${cls}`, thumbs.get(name)));

  const GROUPS = [['Phone', 'phone', 'Phones'], ['Tablet', 'tablet', 'Tablets'], ['Desktop', 'desktop', 'Desktops']];
  const groupHtml = GROUPS.map(([g, ic, many]) => {
    const items = cards.filter((c) => deviceGroup(c.label, c.row) === g);
    if (!items.length) return '';
    const bad = items.filter((c) => c.row && rowStatus(c.row) !== 'pass').length;
    return `<div class="rp-dev-group">
      <h3 class="rp-h3">${icon(ic)} ${items.length > 1 ? many : g} <span class="rp-h2-sub">${items.length} checked${bad ? ` · ${bad} with problems` : ''}</span></h3>
      <ul class="rp-dev-grid rp-dev-${ic}">${items.map((c) => {
        const st = c.row ? rowStatus(c.row) : null;
        const facts = rowFacts(c.row);
        const cap = `${c.label}${c.sub ? ` · ${c.sub}` : ''}`;
        return `<li class="rp-dev-card">
          ${c.shot ? img(c.shot, cap, `Screenshot on ${cap}`, 'rp-dthumb') : '<div class="rp-thumb rp-dthumb rp-none" aria-hidden="true">No screenshot</div>'}
          <div class="rp-dev-title"><span class="rp-dev-name"><b>${esc(c.label)}</b>${c.sub ? `<span class="rp-muted rp-small rp-dev-sub">${esc(c.sub)}</span>` : ''}</span>${st ? stBadge(st) : ''}</div>
          ${facts.length ? `<ul class="rp-dev-facts">${facts.map(([t, isBad]) => `<li class="${isBad ? 'rp-bad' : ''}">${icon(isBad ? 'x' : 'check')}<span>${esc(t)}</span></li>`).join('')}</ul>` : ''}
        </li>`;
      }).join('')}</ul></div>`;
  }).join('');

  let baHtml = '';
  if (ba.length) {
    const before = ba.filter((e) => /before|previous|last|old|baseline/i.test(e.detail ?? ''));
    const after = ba.filter((e) => /after|now|current|new|latest/i.test(e.detail ?? ''));
    const pairs = [];
    if (before.length && after.length) for (let i = 0; i < Math.max(before.length, after.length); i++) pairs.push([before[i], after[i]]);
    else for (let i = 0; i < ba.length; i += 2) pairs.push([ba[i], ba[i + 1]]);
    baHtml = `<div class="rp-dev-group">
      <h3 class="rp-h3">Changes since the last check ${stBadge(res09.status)}</h3>
      <p class="rp-msg">${esc(res09.message)}</p>
      ${pairs.map(([b, a]) => `<div class="rp-ba">
        ${[['Before', b], ['After', a]].map(([t, e]) => (e ? `<figure><figcaption><b>${t}</b>${baNote(e.detail) ? `<span class="rp-muted"> · ${esc(baNote(e.detail))}</span>` : ''}</figcaption>${img(e.screenshot, `${t}: ${e.detail ?? ''}`, `${t}: ${e.detail ?? ''}`, 'rp-bathumb')}</figure>` : '<div></div>')).join('')}
      </div>`).join('')}</div>`;
  }

  return `<section class="rp-card rp-pad rp-devices" aria-labelledby="devices-h">
    <h2 id="devices-h" class="rp-h2">Browsers &amp; devices ${res07 ? stBadge(res07.status) : ''}</h2>
    ${res07 ? `<p class="rp-msg">${esc(res07.message)}</p>` : ''}
    ${print ? '' : '<p class="rp-muted rp-small">Select a screenshot to see it larger.</p>'}
    ${groupHtml}${baHtml}
  </section>`;
}

// ---------- what changed since the last scan ----------

async function fillChanges(root, rec) {
  const slot = root.querySelector('[data-slot="changes"]');
  if (!slot) return;
  try {
    const list = await api('/api/scans');
    const prev = list.filter((s) => s.id !== rec.id && s.url === rec.url && s.state === 'done' && s.createdAt < rec.createdAt)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (!prev) { slot.textContent = ''; return; }
    const old = await api(`/api/scans/${encodeURIComponent(prev.id)}`);
    const oldProblems = new Set((old.results ?? []).filter(isProblem).map((r) => r.id));
    const nowProblems = new Set((rec.results ?? []).filter(isProblem).map((r) => r.id));
    const nowPass = new Set((rec.results ?? []).filter((r) => r.status === 'pass').map((r) => r.id));
    const fixed = [...oldProblems].filter((id) => nowPass.has(id)).length;
    const added = [...nowProblems].filter((id) => !oldProblems.has(id)).length;
    const scoreTxt = old.summary?.score != null && rec.summary?.score != null ? ` Score ${old.summary.score} → ${rec.summary.score}.` : '';
    slot.innerHTML = `Since the check on <a href="#/scan/${esc(prev.id)}">${esc(fmtDate(prev.createdAt))}</a>: <b>${fixed}</b> fixed, <b>${added}</b> new problem${added === 1 ? '' : 's'}.${esc(scoreTxt)}`;
  } catch {
    slot.textContent = '';
  }
}

// ---------- copy suggested code ----------

async function copyCode(btn, root) {
  const text = btn.closest('.rp-code-pane')?.querySelector('pre')?.textContent ?? '';
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch {
    // older browsers / insecure context: select the code and use the legacy command
    try {
      const pre = btn.closest('.rp-code-pane').querySelector('pre');
      const range = document.createRange();
      range.selectNodeContents(pre);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      ok = document.execCommand('copy');
      sel.removeAllRanges();
    } catch { ok = false; }
  }
  const status = root.querySelector('[data-slot="copy-status"]');
  const msg = ok ? 'Copied' : 'Couldn’t copy — select the code and copy it by hand';
  if (status) { status.textContent = ''; setTimeout(() => { status.textContent = msg; }, 30); }
  btn.textContent = ok ? 'Copied' : 'Copy failed';
  btn.classList.toggle('rp-copied', ok);
  clearTimeout(btn._t);
  btn._t = setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('rp-copied'); }, 2000);
}

// ---------- main ----------

function ensureCss() {
  if (typeof document === 'undefined' || document.querySelector('link[href*="css/report.css"]')) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = '/css/report.css';
  document.head.append(l);
}

/** Area to open after switching from the Summary's "Score by area" to the checklist. */
let pendingJump = null;

/**
 * Render a finished scan into `root`.
 * opts: { view: 'pm'|'qa'|'dev', print: boolean, onView(key, focusTab), onRescan(btn), openLightbox(src, caption, trigger) }
 */
export function renderReport(root, rec, opts = {}) {
  ensureCss();
  const print = !!opts.print;
  const results = rec.results ?? [];
  const scanId = rec.id;
  root.classList.add('rp');

  if (print) {
    root.innerHTML = `${summaryCardHtml(rec, true)}${fixFirstHtml(rec, true)}
      <div class="rp-page-break"></div>
      ${areasHtml(rec, true)}
      ${printChecklistHtml(results, scanId)}
      ${manualHtml(results.filter((r) => !SKIPPED.has(r.status)), 'qa', scanId, true, new Set())}
      ${devicesHtml(rec, true)}
      ${pagesHtml(rec, true)}`;
    return fillChanges(root, rec);
  }

  const view = VIEWS.some((v) => v.key === opts.view) ? opts.view : 'pm';
  const ticks = loadTicks(scanId);
  const tabs = VIEWS.map((v) => `<button type="button" role="tab" id="tab-${v.key}" aria-controls="panel" aria-selected="${v.key === view}" tabindex="${v.key === view ? 0 : -1}" data-view="${v.key}">${esc(v.label)}</button>`).join('');

  let body;
  if (view === 'pm') {
    body = `${fixFirstHtml(rec, false)}${areasHtml(rec, false)}
      <p class="rp-cta"><button type="button" class="rp-btn" data-goto="qa">See all ${results.filter((r) => !SKIPPED.has(r.status)).length} checks in the QA checklist ${icon('arrow')}</button></p>`;
  } else {
    body = `${view === 'dev' ? detectionHtml(rec) : ''}${checklistHtml(results)}`;
  }

  root.innerHTML = `${summaryCardHtml(rec, false)}
    <p class="sr-only" aria-live="polite" data-slot="copy-status"></p>
    <div class="rp-viewbar">
      <div class="rp-seg" role="tablist" aria-label="Report view">${tabs}</div>
      <p class="rp-muted rp-small rp-viewhint">${view === 'pm' ? 'The short version for everyone.' : view === 'qa' ? 'Every check, with hand checks to tick off.' : 'Adds check IDs, rules, selectors and raw data.'}</p>
    </div>
    <div id="panel" role="tabpanel" aria-labelledby="tab-${view}" class="rp-panel">${body}</div>
    ${devicesHtml(rec, false)}
    ${pagesHtml(rec, false)}`;

  // view tabs: click, or arrow keys move between them
  const tabEls = [...root.querySelectorAll('[role="tab"]')];
  tabEls.forEach((t, i) => {
    t.addEventListener('click', () => { if (t.dataset.view !== view) opts.onView?.(t.dataset.view); });
    t.addEventListener('keydown', (e) => {
      let next = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = tabEls[(i + 1) % tabEls.length];
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = tabEls[(i - 1 + tabEls.length) % tabEls.length];
      else if (e.key === 'Home') next = tabEls[0];
      else if (e.key === 'End') next = tabEls[tabEls.length - 1];
      if (!next) return;
      e.preventDefault();
      next.focus();
      opts.onView?.(next.dataset.view, true);
    });
  });

  // fill a card / row body the first time it is opened (keeps the page light)
  const fill = (det) => {
    const slot = det.querySelector(':scope > [data-slot="body"]');
    if (!slot || slot.dataset.filled) return;
    const r = results[Number(det.dataset.ri)];
    if (!r) return;
    slot.innerHTML = detailBody(r, view === 'dev' ? 'dev' : 'qa', scanId, { withMessage: false, withGoal: det.dataset.kind === 'fix' });
    slot.dataset.filled = '1';
  };
  root.addEventListener('toggle', (e) => {
    const det = e.target;
    if (det instanceof HTMLDetailsElement && det.open && det.dataset.ri !== undefined) fill(det);
  }, true);

  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-lightbox],[data-action],[data-jump],[data-goto]');
    if (!t || !root.contains(t)) return;
    if (t.dataset.lightbox) { e.preventDefault(); opts.openLightbox?.(t.dataset.lightbox, t.dataset.caption, t); return; }
    if (t.dataset.goto) { opts.onView?.(t.dataset.goto); return; }
    if (t.dataset.jump) { pendingJump = t.dataset.jump; opts.onView?.('qa'); return; }
    const a = t.dataset.action;
    if (a === 'copy') { copyCode(t, root); return; }
    if (a === 'rescan') opts.onRescan?.(t);
    else if (a === 'more-issues') {
      const more = root.querySelector('#fix-more');
      const open = t.getAttribute('aria-expanded') !== 'true';
      more.hidden = !open;
      t.setAttribute('aria-expanded', String(open));
      t.textContent = open ? 'Show fewer issues' : `Show ${plural(more.children.length, 'more issue')}`;
    }
  });

  root.addEventListener('change', (e) => {
    const k = e.target.dataset?.tick;
    if (!k) return;
    if (e.target.checked) ticks.add(k); else ticks.delete(k);
    try { localStorage.setItem(ticksKey(scanId), JSON.stringify([...ticks])); } catch { /* storage full / blocked */ }
    const cnt = root.querySelector('[data-slot="tick-count"]');
    if (cnt) {
      const boxes = [...root.querySelectorAll('[data-tick]')];
      cnt.textContent = `${boxes.filter((b) => b.checked).length} of ${boxes.length} done`;
    }
  });

  if (view !== 'pm') {
    const f = { q: '', status: '', showSkipped: false };
    const list = root.querySelector('[data-slot="list"]');
    const manual = root.querySelector('[data-slot="manual"]');
    const count = root.querySelector('[data-slot="count"]');
    const draw = () => {
      const shown = filterResults(results, f);
      const narrowed = !!(f.q.trim() || f.status);
      list.innerHTML = f.status === 'manual' ? '' : groupsHtml(shown, results, view, narrowed);
      manual.innerHTML = (!f.status || f.status === 'manual') ? manualHtml(shown, view, scanId, false, ticks) : '';
      const auto = shown.filter((r) => r.status !== 'manual').length;
      const hand = shown.length - auto;
      count.textContent = f.status === 'manual' ? `Showing ${plural(hand, 'hand check')}.`
        : `Showing ${plural(auto, 'check')}${hand && !f.status ? ` and ${plural(hand, 'hand check')}` : ''}.`;
    };
    root.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => {
      f.status = b.dataset.filter;
      root.querySelectorAll('[data-filter]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      draw();
    }));
    let qTimer;
    root.querySelector('#f-q').addEventListener('input', (e) => {
      clearTimeout(qTimer);
      qTimer = setTimeout(() => { f.q = e.target.value; draw(); }, 150);
    });
    const skipBtn = root.querySelector('[data-action="skipped"]');
    skipBtn?.addEventListener('click', () => {
      f.showSkipped = !f.showSkipped;
      skipBtn.setAttribute('aria-pressed', String(f.showSkipped));
      const n = results.filter((r) => SKIPPED.has(r.status)).length;
      skipBtn.textContent = f.showSkipped ? `Hide ${plural(n, 'skipped check')}` : `Show ${plural(n, 'skipped check')}`;
      draw();
    });
    const setAll = (open) => {
      list.querySelectorAll('details[data-group]').forEach((d) => { d.open = open; });
      if (view === 'dev' || !open) list.querySelectorAll('details[data-kind="row"]').forEach((d) => { d.open = open; });
    };
    root.querySelector('[data-action="expand"]').addEventListener('click', () => setAll(true));
    root.querySelector('[data-action="collapse"]').addEventListener('click', () => setAll(false));
    draw();

    if (pendingJump) {
      const key = pendingJump;
      pendingJump = null;
      const det = list.querySelector(`details[data-group="${CSS.escape(key)}"]`);
      if (det) {
        det.open = true;
        // after app.js restores the scroll position and focuses the tab
        setTimeout(() => {
          det.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
          det.querySelector('summary')?.focus({ preventScroll: true });
        }, 60);
      }
    }
  } else {
    pendingJump = null;
  }
  fillChanges(root, rec);
  return Promise.resolve();
}
