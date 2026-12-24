#!/usr/bin/env python3
"""Build QA-CHECKLIST.html from QA-CHECKLIST.md.

The markdown stays the source of truth: edit it, then run
    python3 build_html.py
Tables whose first column is "ID" become filterable checks; everything else
(fingerprints, notes, report shape, decisions) is rendered as reference text.
"""
import html
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SRC = HERE / "QA-CHECKLIST.md"
OUT = HERE / "QA-CHECKLIST.html"


def inline(text):
    t = html.escape(text, quote=False)
    t = re.sub(r"`([^`]+)`", r"<code>\1</code>", t)
    t = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", t)
    return t


def split_row(line):
    body = line.strip()
    body = body[1:] if body.startswith("|") else body
    body = body[:-1] if body.endswith("|") and not body.endswith("\\|") else body
    cells = re.split(r"(?<!\\)\|", body)
    return [c.strip().replace("\\|", "|") for c in cells]


def is_sep(line):
    return bool(re.match(r"^\|?\s*:?-{3,}", line.strip()))


def render_blocks(lines):
    """Very small markdown → HTML for paragraphs, lists, tables, h3."""
    out, i = [], 0
    while i < len(lines):
        line = lines[i]
        s = line.strip()
        if not s or s == "---":
            i += 1
            continue
        if s.startswith("### "):
            out.append(f"<h3>{inline(s[4:])}</h3>")
            i += 1
        elif s.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                if not is_sep(lines[i]):
                    rows.append(split_row(lines[i]))
                i += 1
            head, body = rows[0], rows[1:]
            t = ['<div class="tw"><table class="ref"><thead><tr>']
            t += [f"<th>{inline(h)}</th>" for h in head]
            t.append("</tr></thead><tbody>")
            for r in body:
                t.append("<tr>" + "".join(f"<td>{inline(c)}</td>" for c in r) + "</tr>")
            t.append("</tbody></table></div>")
            out.append("".join(t))
        elif re.match(r"^(-|\d+\.)\s", s):
            ordered = bool(re.match(r"^\d+\.", s))
            items = []
            while i < len(lines):
                cur = lines[i]
                cs = cur.strip()
                if re.match(r"^(-|\d+\.)\s", cs):
                    items.append(re.sub(r"^(-|\d+\.)\s+", "", cs))
                elif cs and cur.startswith((" ", "\t")) and items:
                    items[-1] += " " + cs
                else:
                    break
                i += 1
            tag = "ol" if ordered else "ul"
            out.append(f"<{tag}>" + "".join(f"<li>{inline(x)}</li>" for x in items) + f"</{tag}>")
        else:
            para = []
            while i < len(lines):
                cs = lines[i].strip()
                if not cs or cs.startswith(("|", "### ", "- ", "---")) or re.match(r"^\d+\.\s", cs):
                    break
                para.append(cs)
                i += 1
            out.append(f"<p>{inline(' '.join(para))}</p>")
    return "\n".join(out)


def col(head, *names):
    for n in names:
        for idx, h in enumerate(head):
            if h.lower().startswith(n):
                return idx
    return None


def split_guides(lines):
    """Section 15: intro + one guide per '### Title (CODE)' heading."""
    intro, guides, cur = [], [], None
    for line in lines:
        m = re.match(r"^### (.+?)\s*\(([A-Z]+)\)\s*$", line.strip())
        if m:
            cur = {"title": m.group(1), "code": m.group(2), "lines": []}
            guides.append(cur)
        elif cur is None:
            intro.append(line)
        else:
            cur["lines"].append(line)
    return {
        "intro": render_blocks(intro),
        "intro_md": intro,
        "guides": [{"title": g["title"], "code": g["code"], "html": render_blocks(g["lines"]),
                    "md": g["lines"]} for g in guides],
    }


def parse(md):
    lines = md.splitlines()
    title = next((l[2:].strip() for l in lines if l.startswith("# ")), "QA checklist")
    first = next(i for i, l in enumerate(lines) if l.startswith("## "))
    intro = [l for l in lines[:first] if not l.startswith("# ")]

    sections, cur = [], None
    for line in lines[first:]:
        if line.startswith("## "):
            m = re.match(r"## (\d+)\.\s*(.*)", line)
            num, name = (m.group(1), m.group(2)) if m else ("", line[3:])
            cur = {"num": num, "name": name, "lines": []}
            sections.append(cur)
        else:
            cur["lines"].append(line)

    checks, out_sections = [], []
    for sec in sections:
        notes, sub, i, L = [], "", 0, sec["lines"]
        count = 0
        while i < len(L):
            s = L[i].strip()
            if s.startswith("### "):
                sub = s[4:]
                nxt = next((x.strip() for x in L[i + 1:] if x.strip()), "")
                if not (nxt.startswith("|") and split_row(nxt)[0] == "ID"):
                    notes.append(L[i])  # a text heading, not a check sub-group
                i += 1
                continue
            if s.startswith("|") and split_row(s)[0] == "ID":
                head = split_row(s)
                i += 1
                c_rule = col(head, "how", "pass rule")
                c_auto, c_sev, c_app = col(head, "auto"), col(head, "sev"), col(head, "applies")
                c_plain, c_fix, c_eff = col(head, "plain"), col(head, "fix by"), col(head, "effort")
                c_who, c_wcag = col(head, "who confirms"), col(head, "wcag")
                while i < len(L) and L[i].strip().startswith("|"):
                    if is_sep(L[i]):
                        i += 1
                        continue
                    r = split_row(L[i])
                    get = lambda c, d="": r[c] if c is not None and c < len(r) else d
                    checks.append({
                        "id": r[0],
                        "check": inline(r[1]),
                        "rule": inline(get(c_rule)),
                        "auto": get(c_auto, "A"),
                        "sev": get(c_sev, "—"),
                        "applies": get(c_app, "All"),
                        "plain": inline(get(c_plain)),
                        "fix": get(c_fix, "—"),
                        "effort": get(c_eff, "—"),
                        "who": get(c_who, "Tool"),
                        "wcag": inline(get(c_wcag)),
                        "section": sec["num"],
                        "sub": sub,
                        "text": re.sub(r"[`*]", "", " ".join(r)).lower(),
                    })
                    count += 1
                    i += 1
                continue
            notes.append(L[i])
            i += 1
        entry = {
            "num": sec["num"],
            "name": inline(sec["name"]),
            "count": count,
            "notes": render_blocks(notes),
        }
        if sec["name"].lower().startswith("platform guides"):
            entry.update(split_guides(notes))
        out_sections.append(entry)
    return title, render_blocks(intro), out_sections, checks


TEMPLATE = r"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
:root{--ink:#17202e;--muted:#5b6575;--line:#e3e7ee;--bg:#f5f7fb;--card:#fff;--accent:#3557d6;
--c:#b42318;--h:#c4320a;--m:#a15c07;--l:#3e6e2f;--info:#5b6575}
*{box-sizing:border-box}
body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
header.top{background:linear-gradient(120deg,#1f2f6b,#3557d6);color:#fff;padding:28px 20px 72px}
header.top h1{margin:0 0 6px;font-size:26px}
header.top p{margin:0;opacity:.85}
.wrap{max-width:1240px;margin:0 auto;padding:0 20px}
.stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:-52px}
@media(min-width:760px){.stats{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(min-width:1100px){.stats{grid-template-columns:repeat(6,minmax(0,1fr))}}
.stat{background:var(--card);border-radius:12px;padding:14px 16px;box-shadow:0 2px 10px rgba(20,30,60,.08)}
.stat b{display:block;font-size:26px}
.stat span{color:var(--muted);font-size:13px}
.toolbar{position:sticky;top:0;z-index:5;background:var(--bg);padding:14px 0;margin-top:8px;border-bottom:1px solid var(--line)}
.toolbar .row{display:grid;grid-template-columns:1fr;gap:8px}
@media(min-width:760px){.toolbar .row{grid-template-columns:repeat(4,minmax(0,1fr))}}
@media(min-width:1100px){.toolbar .row{grid-template-columns:2fr repeat(8,minmax(0,1fr))}}
td.chk{min-width:230px}
.toolbar .row>*{min-width:0}.toolbar select,.toolbar input{width:100%;min-width:0}.toolbar .row .btns{display:block}
.tech{color:#5b6575;font-size:12.5px;margin-top:2px}
.wcag{background:#eaf4f4;color:#0f5c5c}
.fix{font-size:12.5px;white-space:nowrap}
.eff-Quick{background:#e8f3e2;color:#3e6e2f}.eff-Medium{background:#fdf3dc;color:#a15c07}.eff-Big{background:#fde8e6;color:#b42318}
.who-Anyone{background:#e4ecff;color:#2742a8}
body.plain .tcol{display:none}
.tabs{display:flex;gap:6px;flex-wrap:wrap;margin:18px 0 0;border-bottom:2px solid var(--line)}
.tabs button{border:0;border-bottom:3px solid transparent;border-radius:8px 8px 0 0;background:transparent;padding:10px 14px;font-weight:600;color:var(--muted);margin-bottom:-2px}
.tabs button[aria-selected=true]{color:var(--accent);border-bottom-color:var(--accent);background:#fff}
.tabs button span{font-weight:500;font-size:12px;color:var(--muted);margin-left:4px}
.guide{background:#fff;border-radius:0 0 12px 12px;padding:6px 20px 14px;box-shadow:0 1px 6px rgba(20,30,60,.06)}
.guide h3{margin:16px 0 8px}
.guide table.ref{border:1px solid var(--line)}
.guide table.ref td:first-child{font-weight:600;white-space:nowrap}
.guide ol li{margin:4px 0}
.keynote{background:#f1f4fa;border-radius:10px;margin:12px 0}
.print-only{display:none}
@media print{.tabs,.guide{display:none}.print-only{display:block}}
.dl{display:flex;gap:10px;flex-wrap:wrap;margin-top:12px}
.dl a{color:#fff;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.4);padding:6px 12px;border-radius:8px;text-decoration:none;font-size:14px}
.dl a:hover{background:rgba(255,255,255,.28)}
input,select,button{font:inherit;padding:8px 10px;border:1px solid #cfd6e2;border-radius:8px;background:#fff;color:var(--ink)}
button{cursor:pointer}
button.primary{background:var(--accent);color:#fff;border-color:var(--accent)}
.btns{display:flex;gap:8px;flex-wrap:wrap}
.result{margin-top:8px;color:var(--muted);font-size:13px}
.progress{height:6px;background:var(--line);border-radius:3px;margin-top:6px;overflow:hidden;display:flex}
.progress i{display:block;height:100%}
nav.toc{display:flex;flex-wrap:wrap;gap:6px;margin:16px 0}
nav.toc a{font-size:13px;text-decoration:none;color:var(--ink);background:#fff;border:1px solid var(--line);border-radius:999px;padding:4px 10px}
nav.toc a span{color:var(--muted)}
section.card{background:var(--card);border-radius:12px;margin:16px 0;box-shadow:0 1px 6px rgba(20,30,60,.06);overflow:hidden}
section.card>h2{margin:0;padding:14px 18px;font-size:18px;border-bottom:1px solid var(--line);display:flex;justify-content:space-between;gap:10px}
section.card>h2 small{color:var(--muted);font-weight:500;font-size:13px;white-space:nowrap}
.tw{overflow-x:auto}
table{border-collapse:collapse;width:100%}
th,td{text-align:left;padding:9px 12px;border-bottom:1px solid var(--line);vertical-align:top;font-size:14px}
th{background:#f8fafc;font-size:12px;text-transform:uppercase;letter-spacing:.03em;color:var(--muted)}
td.id{font-family:ui-monospace,Menlo,monospace;font-size:12.5px;white-space:nowrap;font-weight:600}
td.sub{background:#f1f4fa;font-weight:600;font-size:13px;color:#33415c}
code{font-family:ui-monospace,Menlo,monospace;font-size:12.5px;background:#eef1f7;padding:1px 5px;border-radius:4px}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap}
.sev-C{background:#fde8e6;color:var(--c)}.sev-H{background:#fdebe1;color:var(--h)}
.sev-M{background:#fdf3dc;color:var(--m)}.sev-L{background:#e8f3e2;color:var(--l)}.sev-info{background:#eef1f5;color:var(--info)}
.auto-A{background:#e4ecff;color:#2742a8}.auto-P{background:#f1e6ff;color:#6a2fb3}.auto-M{background:#ffe9f1;color:#a3195b}
.app{font-size:12px;color:var(--muted)}
.qa{display:flex;gap:4px}
.qa button{padding:3px 8px;font-size:12px;border-radius:6px;background:#fff}
.qa button.on[data-v=pass]{background:#2f7d32;color:#fff;border-color:#2f7d32}
.qa button.on[data-v=fail]{background:#b42318;color:#fff;border-color:#b42318}
.qa button.on[data-v=na]{background:#5b6575;color:#fff;border-color:#5b6575}
tr.st-pass td{background:#f4fbf3}tr.st-fail td{background:#fff5f4}tr.st-na td{opacity:.6}
.notes{padding:4px 18px 10px;color:#2b3445}
.notes table.ref{margin:8px 0;border:1px solid var(--line)}
.notes h3{font-size:15px;margin:14px 0 6px}
.legend{background:#fff;border-radius:12px;padding:6px 18px;margin:16px 0;box-shadow:0 1px 6px rgba(20,30,60,.06)}
.empty{padding:40px;text-align:center;color:var(--muted)}
.urlhint{margin:12px 0;padding:14px 16px;border-radius:10px;background:#fff8e6;border:1px solid #f0d58a;color:#5a4300}
.urlhint a{color:#1f2f6b;font-weight:600}
details.ref summary{cursor:pointer;padding:10px 18px;font-weight:600;color:var(--accent)}
footer{color:var(--muted);font-size:12px;text-align:center;padding:30px}
@media print{.toolbar,nav.toc,.qa,.btns{display:none}header.top{padding:12px 0;background:none;color:var(--ink)}.stats{margin-top:0}section.card{break-inside:avoid-page;box-shadow:none;border:1px solid var(--line)}body{background:#fff}}
</style>
</head>
<body>
<header class="top"><div class="wrap"><h1>__TITLE__</h1><p>Paste a URL → detect the platform → run every check that applies → one report.</p>
<div class="dl"><a href="QA-CHECKLIST.xlsx" download>Download Excel</a><a href="QA-CHECKLIST.pdf" target="_blank" rel="noopener">Open PDF</a><a href="https://github.com/param-arista/siteProof" target="_blank" rel="noopener">GitHub repo</a></div></div></header>
<div class="wrap">
  <div class="stats" id="stats"></div>

  <div class="tabs" id="tabs" role="tablist" aria-label="Site type"></div>
  <div id="guide"></div>

  <div class="toolbar">
    <div class="row">
      <input id="q" type="search" placeholder="Search the checklist (e.g. sitemap, xmlrpc, contrast)" aria-label="Search checks">
      <select id="fSec" aria-label="Category"><option value="">All categories</option></select>
      <select id="fPlat" aria-label="Platform">
        <option value="">All platforms</option>
        <option value="WP">WordPress</option><option value="WC">WooCommerce</option>
        <option value="SH">Shopify</option><option value="MG">Magento</option>
        <option value="DR">Drupal</option><option value="JM">Joomla</option>
        <option value="BC">BigCommerce</option><option value="WX">Wix</option>
        <option value="SQ">Squarespace</option><option value="WF">Webflow</option>
        <option value="NONE">Other / custom site</option>
      </select>
      <select id="fAuto" aria-label="Automation">
        <option value="">Any automation</option><option value="A">A — fully automatic</option>
        <option value="P">P — auto flag, person confirms</option><option value="M">M — manual only</option>
      </select>
      <select id="fSev" aria-label="Severity">
        <option value="">Any severity</option><option value="C">Critical</option><option value="H">High</option>
        <option value="M">Medium</option><option value="L">Low</option><option value="info">Info</option>
      </select>
      <select id="fFix" aria-label="Fix by">
        <option value="">Anyone fixes</option><option>Content editor</option><option>Designer</option>
        <option>Developer</option><option>Platform / app vendor</option><option>Client</option>
      </select>
      <select id="fWho" aria-label="Who confirms">
        <option value="">Any tester</option><option value="Anyone">Anyone can confirm (non-technical)</option>
        <option value="QA">Needs QA</option><option value="Developer">Needs a developer</option><option value="Tool">Fully automatic</option>
      </select>
      <select id="fView" aria-label="View">
        <option value="full">Full detail (QA / developer)</option><option value="plain">Plain view (PM / client)</option>
      </select>
      <div class="btns">
        <select id="fQa" aria-label="QA status">
          <option value="">Any status</option><option value="open">Not checked</option>
          <option value="pass">Pass</option><option value="fail">Fail</option><option value="na">N/A</option>
        </select>
      </div>
    </div>
    <div class="result"><span id="count"></span>
      <span class="btns" style="display:inline-flex;margin-left:10px">
        <button id="csv" class="primary" type="button">Export CSV</button>
        <button id="clear" type="button">Clear filters</button>
        <button id="reset" type="button">Reset QA marks</button>
      </span>
    </div>
    <div class="progress" id="progress" title="QA progress"></div>
  </div>

  <nav class="toc" id="toc" aria-label="Sections"></nav>

  <details class="legend ref"><summary>About this checklist &amp; legend</summary><div class="notes">__INTRO__</div></details>

  <div id="list"></div>
  <div id="urlhint" class="urlhint" role="status" hidden></div>
  <div id="none" class="empty" hidden>No checks match these filters.</div>
  <div id="ref"></div>
</div>
<footer>Generated from QA-CHECKLIST.md by build_html.py — edit the markdown, then re-run the script. QA marks are saved in this browser only.</footer>

<script>
const SECTIONS = __SECTIONS__;
const CHECKS = __CHECKS__;
const KEY = 'website-check-qa-marks';
let marks = JSON.parse(localStorage.getItem(KEY) || '{}');
const $ = s => document.querySelector(s);

const PLAT = { WP:['WP'], WC:['WC','WP','EC'], SH:['SH','EC'], MG:['MG','EC'], DR:['DR'], JM:['JM'], BC:['BC','EC'], WX:['WX','EC'], SQ:['SQ','EC'], WF:['WF','EC'], NONE:[] };
const sevKey = s => { const c = (s||'').trim()[0]; return 'CHML'.includes(c) && c ? c : 'info'; };
const SEV_NAME = {C:'Critical',H:'High',M:'Medium',L:'Low',info:'Info'};
const tokens = a => a.split(/[,\s]+/).filter(Boolean);

function applies(c, plat){
  if(!plat) return true;
  const t = tokens(c.applies);
  return t.includes('All') || t.some(x => PLAT[plat].includes(x));
}
/* The scanner app (SiteProof). Empty until it is online; then a pasted address opens it. */
const APP_URL = '';
const looksLikeUrl = v => /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(v.trim());
function urlHint(){
  const v = $('#q').value.trim(), box = $('#urlhint');
  if(!looksLikeUrl(v)){ box.hidden = true; return; }
  const site = v.replace(/</g,'&lt;');
  box.innerHTML = APP_URL
    ? `This box only searches the checklist. To check <b>${site}</b>, <a href="${APP_URL}/?url=${encodeURIComponent(v)}" target="_blank" rel="noopener">open the SiteProof scanner →</a>`
    : `This box only searches the checklist — it doesn't scan sites. To check <b>${site}</b>, use the SiteProof scanner app (being set up; ask the team for its link, or run it locally — see the README on GitHub).`;
  box.hidden = false;
}
function matches(c){
  const raw = $('#q').value.trim();
  const q = looksLikeUrl(raw) ? '' : raw.toLowerCase();
  if(q && !q.split(/\s+/).every(w => c.text.includes(w))) return false;
  if($('#fSec').value && c.section !== $('#fSec').value) return false;
  if(!applies(c, $('#fPlat').value)) return false;
  if($('#fAuto').value && c.auto !== $('#fAuto').value) return false;
  if($('#fFix').value && c.fix !== $('#fFix').value) return false;
  if($('#fWho').value && !c.who.startsWith($('#fWho').value)) return false;
  if($('#fSev').value){ const s = c.sev.split('/').map(x => sevKey(x)); if(!s.includes($('#fSev').value)) return false; }
  const f = $('#fQa').value, m = marks[c.id];
  if(f === 'open' && m) return false;
  if(f && f !== 'open' && m !== f) return false;
  return true;
}
function sevPills(s){
  if(s.trim()==='—' || !s.trim()) return '<span class="pill sev-info">Info</span>';
  return s.split('/').map(x => { const k = sevKey(x); return `<span class="pill sev-${k}">${SEV_NAME[k]}</span>`; }).join(' ');
}
const AUTO_NAME = {A:'Auto',P:'Partial',M:'Manual'};

function stats(){
  const n = CHECKS.length, by = k => CHECKS.filter(c => c.auto === k).length;
  const crit = CHECKS.filter(c => c.sev.includes('C')).length;
  $('#stats').innerHTML = [
    [n,'checks in total'],[by('A'),'fully automatic'],[by('P'),'auto + person confirms'],
    [by('M'),'manual only'],[CHECKS.filter(c => c.who === 'Anyone').length,'anyone can confirm'],[crit,'critical if failed']
  ].map(([b,s]) => `<div class="stat"><b>${b}</b><span>${s}</span></div>`).join('');
}

function render(){
  const list = $('#list'); list.innerHTML = '';
  let shown = 0;
  for(const sec of SECTIONS){
    if(!sec.count) continue;
    const rows = CHECKS.filter(c => c.section === sec.num && matches(c));
    if(!rows.length) continue;
    shown += rows.length;
    let lastSub = null, body = '';
    for(const c of rows){
      if(c.sub && c.sub !== lastSub){ body += `<tr><td class="sub" colspan="10">${c.sub}</td></tr>`; }
      lastSub = c.sub;
      const m = marks[c.id] || '';
      body += `<tr class="${m ? 'st-'+m : ''}" data-id="${c.id}">
        <td class="id">${c.id}</td><td class="chk"><strong>${c.plain || c.check}</strong>${c.plain ? `<div class="tech">${c.check}</div>` : ''}</td>
        <td class="tcol">${c.rule}${c.wcag ? ` <span class="pill wcag">WCAG ${c.wcag}</span>` : ''}</td>
        <td class="tcol"><span class="pill auto-${c.auto}">${AUTO_NAME[c.auto]||c.auto}</span></td>
        <td>${sevPills(c.sev)}</td><td class="fix">${c.fix}</td>
        <td>${c.effort !== '—' ? `<span class="pill eff-${c.effort}">${c.effort}</span>` : '—'}</td>
        <td>${c.who === 'Tool' ? '<span class="app">Tool</span>' : `<span class="pill who-${c.who.split(' ')[0]}">${c.who}</span>`}</td>
        <td class="app tcol">${c.applies}</td>
        <td><div class="qa">${['pass','fail','na'].map(v => `<button type="button" data-v="${v}" class="${m===v?'on':''}" aria-pressed="${m===v}">${v==='na'?'N/A':v[0].toUpperCase()+v.slice(1)}</button>`).join('')}</div></td></tr>`;
    }
    const el = document.createElement('section');
    el.className = 'card'; el.id = 's'+sec.num;
    el.innerHTML = `<h2><span>${sec.num}. ${sec.name}</span><small>${rows.length} of ${sec.count}</small></h2>
      <div class="tw"><table><thead><tr><th>ID</th><th>Check</th><th class="tcol">How / pass rule</th><th class="tcol">Auto</th><th>Severity</th><th>Fix by</th><th>Effort</th><th>Who confirms</th><th class="tcol">Applies</th><th>QA</th></tr></thead><tbody>${body}</tbody></table></div>
      ${sec.notes.trim() ? `<details class="ref"><summary>Notes for this section</summary><div class="notes">${sec.notes}</div></details>` : ''}`;
    list.appendChild(el);
  }
  $('#none').hidden = shown > 0;
  urlHint();
  $('#count').textContent = `Showing ${shown} of ${CHECKS.length} checks`;
  progress();
}

function progress(){
  const n = CHECKS.length, cnt = v => CHECKS.filter(c => marks[c.id] === v).length;
  const p = cnt('pass'), f = cnt('fail'), na = cnt('na');
  $('#progress').innerHTML = `<i style="width:${p/n*100}%;background:#2f7d32"></i><i style="width:${f/n*100}%;background:#b42318"></i><i style="width:${na/n*100}%;background:#9aa3b2"></i>`;
  $('#progress').title = `QA: ${p} pass, ${f} fail, ${na} N/A, ${n-p-f-na} not checked`;
}

const GUIDES = (SECTIONS.find(s => s.guides) || {}).guides || [];
const GUIDE_SEC = SECTIONS.find(s => s.guides);
let tab = '';
function applicableCount(code){ return CHECKS.filter(c => applies(c, code)).length; }
function tabs(){
  const all = [{code:'', title:'All checks'}].concat(GUIDES);
  $('#tabs').innerHTML = all.map(g => `<button type="button" role="tab" data-code="${g.code}" aria-selected="${g.code===tab}">${g.title}<span>${applicableCount(g.code)}</span></button>`).join('');
  const g = GUIDES.find(x => x.code === tab);
  $('#guide').innerHTML = g ? `<div class="guide">
      <h2 style="margin:12px 0 4px;font-size:20px">${g.title}</h2>
      <p style="color:var(--muted);margin:0 0 6px">What to have ready, how to get it, and the steps to run SiteProof. The checks below are filtered to ${g.title}.</p>
      <details class="keynote ref"><summary>How SiteProof keeps passwords and keys</summary><div class="notes">${GUIDE_SEC.intro}</div></details>
      ${g.html}</div>` : '';
}
function setTab(code, push){
  tab = code; $('#fPlat').value = code; tabs(); render();
  if(push) history.replaceState(null, '', code ? '#platform=' + code : location.pathname);
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button[data-code]'); if(b) setTab(b.dataset.code, true); });
$('#tabs').addEventListener('keydown', e => {
  if(!['ArrowLeft','ArrowRight'].includes(e.key)) return;
  const bs = [...$('#tabs').querySelectorAll('button')], i = bs.indexOf(document.activeElement);
  if(i < 0) return; const n = bs[(i + (e.key === 'ArrowRight' ? 1 : bs.length - 1)) % bs.length];
  n.focus(); setTab(n.dataset.code, true);
});
$('#fPlat').addEventListener('input', () => { const v = $('#fPlat').value; tab = GUIDES.some(g => g.code === v) ? v : ''; tabs(); });

function toc(){
  const opts = $('#fSec');
  $('#toc').innerHTML = SECTIONS.map(s => {
    if(s.count){ opts.insertAdjacentHTML('beforeend', `<option value="${s.num}">${s.num}. ${s.name.replace(/<[^>]+>/g,'')}</option>`); }
    return `<a href="${s.guides ? '#tabs' : '#s' + s.num}">${s.num}. ${s.name.replace(/\(.*\)/,'').trim()} <span>${s.count || ''}</span></a>`;
  }).join('');
  $('#ref').innerHTML = SECTIONS.filter(s => !s.count).map(s =>
    `<section class="card${s.guides ? ' print-only' : ''}" id="s${s.num}"><h2><span>${s.num}. ${s.name}</span><small>reference</small></h2><div class="notes">${s.notes}</div></section>`).join('');
}

$('#list').addEventListener('click', e => {
  const b = e.target.closest('.qa button'); if(!b) return;
  const id = b.closest('tr').dataset.id, v = b.dataset.v;
  if(marks[id] === v) delete marks[id]; else marks[id] = v;
  localStorage.setItem(KEY, JSON.stringify(marks));
  render();
});
const FILTERS = ['#q','#fSec','#fPlat','#fAuto','#fSev','#fFix','#fWho','#fQa'];
FILTERS.forEach(s => $(s).addEventListener('input', render));
$('#fView').addEventListener('input', () => document.body.classList.toggle('plain', $('#fView').value === 'plain'));
$('#clear').onclick = () => { FILTERS.forEach(s => $(s).value=''); render(); };
$('#reset').onclick = () => { if(confirm('Clear every Pass / Fail / N/A mark?')){ marks = {}; localStorage.removeItem(KEY); render(); } };
$('#csv').onclick = () => {
  const strip = h => h.replace(/<[^>]+>/g,'').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>');
  const q = v => `"${String(v).replace(/"/g,'""')}"`;
  const secName = n => strip((SECTIONS.find(s => s.num === n)||{}).name || '');
  const rows = [['ID','Category','Sub-group','Plain headline','Check','How / pass rule','WCAG','Auto','Severity','Fix by','Effort','Who confirms','Applies','QA status']]
    .concat(CHECKS.filter(matches).map(c => [c.id, secName(c.section), c.sub, strip(c.plain), strip(c.check), strip(c.rule), strip(c.wcag), c.auto, c.sev, c.fix, c.effort, c.who, c.applies, marks[c.id]||'']));
  const blob = new Blob(['\ufeff' + rows.map(r => r.map(q).join(',')).join('\n')], {type:'text/csv'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'website-check-qa.csv'; a.click();
};

stats(); toc();
{ const m = location.hash.match(/platform=([A-Z]+)/); setTab(m && GUIDES.some(g => g.code === m[1]) ? m[1] : '', false); }
</script>
</body>
</html>
"""


def main():
    title, intro, sections, checks = parse(SRC.read_text(encoding="utf-8"))
    dump = lambda o: json.dumps(o, ensure_ascii=False).replace("</", "<\\/")
    page = (TEMPLATE.replace("__TITLE__", html.escape(title))
            .replace("__INTRO__", intro)
            .replace("__SECTIONS__", dump(sections))
            .replace("__CHECKS__", dump(checks)))
    OUT.write_text(page, encoding="utf-8")
    print(f"Wrote {OUT.name}: {len(checks)} checks in {sum(1 for s in sections if s['count'])} sections")


def write_json(path):
    """Check metadata for the SiteProof app (app/src/data/checks.json)."""
    _, _, sections, checks = parse(SRC.read_text(encoding="utf-8"))
    names = {s["num"]: re.sub(r"<[^>]+>", "", s["name"]) for s in sections}
    strip = lambda h: html.unescape(re.sub(r"<[^>]+>", "", h)).strip()
    out = []
    for c in checks:
        sev = [p.strip()[0] for p in c["sev"].split("/") if p.strip() and p.strip()[0] in "CHML"]
        out.append({
            "id": c["id"], "section": c["section"], "sectionName": names[c["section"]],
            "sub": strip(c["sub"]), "check": strip(c["check"]), "plain": strip(c["plain"]),
            "rule": strip(c["rule"]), "wcag": strip(c["wcag"]), "auto": c["auto"],
            "severity": sev[0] if sev else "I", "applies": [a for a in re.split(r"[,\s]+", c["applies"]) if a],
            "fixBy": c["fix"], "effort": c["effort"], "whoConfirms": c["who"],
        })
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Wrote {path}: {len(out)} checks")


if __name__ == "__main__":
    if "--json" in sys.argv:
        write_json(sys.argv[sys.argv.index("--json") + 1])
    else:
        main()
