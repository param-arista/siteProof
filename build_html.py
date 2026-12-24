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


def friendly_guide(lines):
    """One platform guide as a card: 'What to have ready' table → checklist,
    'Steps' list → numbered steps, bold-only paragraphs → headings."""
    out, buf, i = [], [], 0

    def flush():
        if buf:
            h = render_blocks(buf)
            h = re.sub(r"<p><strong>([^<]+)</strong></p>", r'<h3 class="g-h">\1</h3>', h)
            h = h.replace("<ol>", '<ol class="steps">')
            out.append(h)
            buf.clear()

    while i < len(lines):
        s = lines[i].strip()
        if s.startswith("|") and split_row(s)[0].lower() == "item":
            flush()
            head = [h.lower() for h in split_row(s)]
            rows = []
            i += 1
            while i < len(lines) and lines[i].strip().startswith("|"):
                if not is_sep(lines[i]):
                    rows.append(split_row(lines[i]))
                i += 1
            ci = lambda name: next((k for k, h in enumerate(head) if h.startswith(name)), None)
            c_need, c_unl, c_where = ci("needed"), ci("unlocks"), ci("where")
            items = []
            for r in rows:
                get = lambda c: r[c] if c is not None and c < len(r) else ""
                need, unl, where = get(c_need), get(c_unl), get(c_where)
                low = need.lower()
                if low.startswith("required"):
                    badge = '<span class="need need-req">Required</span>'
                elif low.startswith("optional"):
                    badge = '<span class="need need-opt">Optional</span>'
                else:
                    badge = '<span class="need need-if">If needed</span>'
                when = "" if low.startswith(("required", "optional")) or not need else \
                    f'<div class="ri-line"><span class="lbl">When:</span> {inline(need)}</div>'
                items.append(
                    '<li class="ready-item"><span class="tick" aria-hidden="true">'
                    '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M3 8.5l3 3 7-7" fill="none" '
                    'stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>'
                    f'<div class="ri-body"><div class="ri-head"><strong>{inline(r[0])}</strong> {badge}</div>{when}'
                    + (f'<div class="ri-line"><span class="lbl">Unlocks:</span> {inline(unl)}</div>' if unl and unl != "—" else "")
                    + (f'<div class="ri-line"><span class="lbl">Where to get it:</span> {inline(where)}</div>' if where and where != "—" else "")
                    + "</div></li>")
            out.append('<ul class="ready">' + "".join(items) + "</ul>")
            continue
        buf.append(lines[i])
        i += 1
    flush()
    return "\n".join(out)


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
        "guides": [{"title": g["title"], "code": g["code"], "html": friendly_guide(g["lines"]),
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
<title>SiteProof QA checklist</title>
<meta name="description" content="Every check SiteProof runs on a website, in plain words, with step-by-step guides per platform.">
<style>
:root{--ink:#17202e;--muted:#56606f;--line:#e3e7ee;--bg:#f5f7fb;--card:#fff;--navy:#1f2f6b;--accent:#3557d6;
--c:#b42318;--h:#a8290a;--m:#8a4d05;--l:#3e6e2f;--info:#56606f;--radius:12px;
--shadow:0 1px 3px rgba(20,30,60,.06),0 6px 20px rgba(20,30,60,.06);--tb:0px}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
@media (prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important;animation:none!important}}
body{margin:0;font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:var(--ink);background:var(--bg)}
a{color:var(--accent)}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px;border-radius:6px}
.sr{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.skip{position:absolute;left:12px;top:-60px;background:#fff;color:var(--navy);padding:10px 14px;border-radius:8px;z-index:50;font-weight:600}
.skip:focus{top:12px}
.wrap{max-width:1180px;margin:0 auto;padding:0 20px}
@media(max-width:480px){.wrap{padding:0 14px}}

/* Header */
header.top{background:linear-gradient(125deg,var(--navy),#2c46a8 60%,var(--accent));color:#fff;padding:26px 0 76px}
header.top :focus-visible{outline-color:#fff}
.brand{display:flex;align-items:flex-start;justify-content:space-between;gap:16px 24px;flex-wrap:wrap}
.brand-l{display:flex;gap:14px;align-items:center;min-width:0}
.logo{flex:none;width:46px;height:46px;border-radius:12px;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.35);display:grid;place-items:center}
header.top h1{margin:0;font-size:26px;line-height:1.2;letter-spacing:-.01em}
header.top p.lead{margin:4px 0 0;color:#e6ebff;font-size:15.5px;max-width:640px}
.scan{display:inline-flex;align-items:center;gap:8px;min-height:46px;padding:0 20px;border-radius:999px;background:#fff;color:var(--navy);font-weight:700;text-decoration:none;box-shadow:0 4px 14px rgba(10,20,60,.25)}
.scan:hover{background:#eef2ff}
.checkbox-form{margin-top:22px;padding:20px;border-radius:16px;background:#fff;color:var(--ink);box-shadow:0 8px 28px rgba(10,20,60,.28)}
.ck-label{display:block;font-size:19px;font-weight:800;color:var(--navy);margin-bottom:10px}
.ck-row{display:flex;gap:10px;flex-wrap:wrap}
.ck-row input{flex:1 1 260px;min-width:0;min-height:54px;padding:0 16px;font-size:17px;border:2px solid #b9c2d3;border-radius:12px;color:var(--ink)}
.ck-row input:focus{outline:3px solid var(--accent);outline-offset:1px;border-color:var(--accent)}
.ck-btn{flex:0 0 auto;min-height:54px;padding:0 26px;border:0;border-radius:12px;background:var(--accent);color:#fff;font-size:17px;font-weight:800;cursor:pointer}
.ck-btn:hover{background:#2846b8}.ck-btn:focus-visible{outline:3px solid var(--navy);outline-offset:2px}
.ck-err{margin:8px 0 0;color:var(--c);font-weight:700;font-size:15px}.ck-err:empty{display:none}
.ck-note{margin:8px 0 0;color:var(--muted);font-size:14px}
@media (max-width:560px){.ck-btn{flex:1 1 100%}}
.soon{display:inline-flex;align-items:center;gap:8px;min-height:40px;padding:0 16px;border-radius:999px;background:rgba(255,255,255,.12);border:1px dashed rgba(255,255,255,.55);color:#eef1ff;font-size:14px;font-weight:600}
.soon i{width:8px;height:8px;border-radius:50%;background:#ffd36b}
@media(max-width:599px){header.top{padding-top:20px}.brand-l{align-items:flex-start}.logo{width:36px;height:36px;border-radius:10px}.logo svg{width:20px;height:20px}header.top h1{font-size:23px}header.top p.lead{font-size:15px}.chips .chips-l{flex-basis:100%}.tabs button{font-size:13.5px}}

/* Stats */
.stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:-54px}
@media(min-width:760px){.stats{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(min-width:1100px){.stats{grid-template-columns:repeat(6,minmax(0,1fr))}}
.stat{background:var(--card);border-radius:var(--radius);padding:14px 16px;box-shadow:var(--shadow)}
.stat b{display:block;font-size:24px;line-height:1.2;color:var(--navy)}
.stat span{color:var(--muted);font-size:13px}

/* Platform tabs */
.tabs-h{margin:28px 0 10px;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.tabs{display:flex;gap:8px;flex-wrap:wrap}
.tabs button{display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:4px 14px 4px 5px;border-radius:999px;border:1px solid var(--line);background:#fff;color:var(--ink);font:inherit;font-weight:600;font-size:14px;cursor:pointer;box-shadow:0 1px 2px rgba(20,30,60,.05);transition:background .15s,border-color .15s}
.tabs button:hover{border-color:#b9c4dc;background:#f8faff}
.tabs button .ico{flex:none;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;color:#fff;font-size:12px;font-weight:800;letter-spacing:-.02em}
.tabs button .n{font-weight:500;font-size:12px;color:var(--muted);background:#f0f3f9;border-radius:999px;padding:1px 8px}
.tabs button[aria-selected=true]{background:var(--navy);border-color:var(--navy);color:#fff}
.tabs button[aria-selected=true] .n{background:rgba(255,255,255,.18);color:#fff}
.tabs button[aria-selected=true] .ico{box-shadow:0 0 0 2px #fff}

/* Platform guide card */
.guide{background:#fff;border-radius:var(--radius);padding:20px 22px 22px;margin-top:14px;box-shadow:var(--shadow);border-top:4px solid var(--accent)}
.guide>h2{margin:0;font-size:21px;color:var(--navy)}
.guide .g-sub{color:var(--muted);margin:4px 0 6px}
.g-grid{display:grid;grid-template-columns:1fr;gap:8px 32px}
@media(min-width:960px){.g-grid{grid-template-columns:minmax(0,1.25fr) minmax(0,1fr)}}
.g-h{font-size:16px;margin:18px 0 10px;color:var(--navy)}
ul.ready{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.ready-item{display:flex;gap:12px;padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:#fbfcfe}
.tick{flex:none;width:24px;height:24px;border-radius:50%;background:#e4f2e1;color:#2f6b24;display:grid;place-items:center;margin-top:1px}
.ri-body{min-width:0}
.ri-head{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center}
.ri-line{font-size:13.5px;color:#3a4454;margin-top:4px;overflow-wrap:anywhere}
.lbl{font-weight:600;color:var(--ink)}
.need{font-size:11.5px;font-weight:700;padding:2px 8px;border-radius:999px;white-space:nowrap}
.need-req{background:var(--navy);color:#fff}.need-opt{background:#eef1f7;color:#3a4454}.need-if{background:#fff3d6;color:#6b4a00}
ol.steps{list-style:none;counter-reset:st;margin:0;padding:0;display:grid;gap:10px}
ol.steps li{counter-increment:st;position:relative;padding:2px 0 2px 44px;min-height:32px}
ol.steps li::before{content:counter(st);position:absolute;left:0;top:0;width:32px;height:32px;border-radius:50%;background:#e8edff;color:var(--navy);font-weight:800;display:grid;place-items:center;font-size:14px}
.guide p{margin:8px 0}
.keynote{background:#f3f6fb;border-radius:10px;margin:18px 0 0}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;background:#eef1f7;color:#1f2f6b;padding:1px 6px;border-radius:5px;border:1px solid #e0e5ef;overflow-wrap:anywhere}

/* Toolbar */
.toolbar{background:var(--bg);padding:14px 0 10px;margin-top:22px;z-index:20}
@media(min-width:760px){.toolbar{position:sticky;top:0;border-bottom:1px solid var(--line)}}
.tb-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.search{position:relative;flex:1 1 280px;min-width:0}
.search svg{position:absolute;left:14px;top:50%;transform:translateY(-50%);color:var(--muted);pointer-events:none}
.search input{width:100%;min-height:46px;padding:10px 14px 10px 42px;font-size:15.5px;border-radius:999px;border:1px solid #c9d1df;background:#fff}
.search input:focus{border-color:var(--accent)}
input,select,button{font:inherit;color:var(--ink)}
select{min-height:44px;padding:8px 10px;border:1px solid #c9d1df;border-radius:10px;background:#fff;width:100%;min-width:0}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:44px;padding:0 16px;border-radius:999px;border:1px solid #c9d1df;background:#fff;cursor:pointer;font-weight:600;font-size:14px;white-space:nowrap}
.btn:hover{background:#f3f6fc}
.btn .badge{background:var(--accent);color:#fff;border-radius:999px;font-size:11.5px;padding:0 7px;line-height:18px}
.btn[aria-expanded=true]{background:#e8edff;border-color:#b6c4f2;color:var(--navy)}
.chips{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}
.chips .chips-l{font-size:13px;color:var(--muted);font-weight:600;margin-right:2px}
.chip{display:inline-flex;align-items:center;gap:6px;min-height:44px;padding:0 14px;border-radius:999px;border:1px solid #c9d1df;background:#fff;cursor:pointer;font-size:14px;font-weight:600}
.chip .ck{width:16px;height:16px;border-radius:50%;border:2px solid #9aa5b8;display:grid;place-items:center}
.chip[aria-pressed=true]{background:var(--navy);border-color:var(--navy);color:#fff}
.chip[aria-pressed=true] .ck{border-color:#fff;background:#fff;color:var(--navy)}
.chip[aria-pressed=true] .ck::after{content:"";width:8px;height:8px;border-radius:50%;background:var(--navy)}
.result{display:flex;gap:8px 14px;align-items:center;flex-wrap:wrap;margin-top:10px;font-size:14px;color:var(--muted)}
.result #count{font-weight:600;color:var(--ink)}
.linkbtn{background:none;border:0;color:var(--accent);font-weight:600;cursor:pointer;min-height:44px;padding:0 6px;text-decoration:underline;text-underline-offset:3px}
.more{display:grid;grid-template-columns:repeat(1,minmax(0,1fr));gap:12px;margin-top:12px;padding:16px;background:#fff;border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
@media(min-width:600px){.more{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(min-width:960px){.more{grid-template-columns:repeat(4,minmax(0,1fr))}}
.more label{display:block;font-size:13px;font-weight:600;margin-bottom:4px}
.more[hidden]{display:none}
details.menu{position:relative}
details.menu summary{list-style:none}
details.menu summary::-webkit-details-marker{display:none}
details.menu .pop{position:absolute;right:0;top:calc(100% + 6px);background:#fff;border:1px solid var(--line);border-radius:var(--radius);box-shadow:0 10px 30px rgba(20,30,60,.16);padding:6px;min-width:210px;z-index:30}
details.menu .pop button{display:block;width:100%;text-align:left;min-height:44px;padding:0 12px;border:0;background:none;border-radius:8px;cursor:pointer;font-size:14px}
details.menu .pop button:hover{background:#f1f4fb}
details.menu .pop .danger{color:var(--c)}
.progress{height:6px;background:var(--line);border-radius:3px;margin-top:10px;overflow:hidden;display:flex}
.progress i{display:block;height:100%}
.urlhint{margin:12px 0 0;padding:14px 16px;border-radius:var(--radius);background:#fff8e6;border:1px solid #f0d58a;color:#4d3900;font-size:14.5px}
.urlhint a{color:var(--navy);font-weight:700}

/* Section chips */
nav.toc{display:flex;flex-wrap:wrap;gap:6px;margin:16px 0}
nav.toc a{display:inline-flex;align-items:center;gap:6px;min-height:36px;font-size:13px;text-decoration:none;color:var(--ink);background:#fff;border:1px solid var(--line);border-radius:999px;padding:4px 12px}
nav.toc a:hover{border-color:#b9c4dc}
nav.toc a span{color:var(--muted);font-size:12px}
@media(pointer:coarse),(max-width:759px){nav.toc a{min-height:44px}}

/* Check list */
section.card{background:var(--card);border-radius:var(--radius);margin:16px 0;box-shadow:var(--shadow);scroll-margin-top:calc(var(--tb) + 8px)}
section.card>h2{position:sticky;top:var(--tb);z-index:4;margin:0;padding:14px 18px;font-size:17px;background:#fff;border-bottom:1px solid var(--line);border-radius:var(--radius) var(--radius) 0 0;display:flex;justify-content:space-between;align-items:center;gap:10px}
section.card>h2 small{color:var(--muted);font-weight:600;font-size:12.5px;white-space:nowrap;background:#f0f3f9;border-radius:999px;padding:2px 10px}
h3.sub{margin:0;padding:9px 18px;background:#f4f6fb;font-size:13px;font-weight:700;color:#33415c;border-bottom:1px solid var(--line)}
ul.checks{list-style:none;margin:0;padding:0}
.row{display:grid;grid-template-columns:86px minmax(0,1fr) minmax(0,250px) auto;gap:6px 18px;padding:14px 18px;border-bottom:1px solid var(--line);align-items:start}
.row:last-child{border-bottom:0}
.c-id{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;font-weight:700;color:#3a4454;padding-top:2px}
.c-head{font-weight:700;font-size:15.5px;line-height:1.4}
.c-tech{color:var(--muted);font-size:13px;margin-top:3px}
.c-rule{color:#3a4454;font-size:13px;margin-top:6px;overflow-wrap:anywhere}
.c-meta{display:flex;flex-wrap:wrap;gap:6px;align-content:flex-start}
.c-sm{width:100%;font-size:12.5px;color:var(--muted)}
.c-sm b{color:#3a4454;font-weight:600}
.pill{display:inline-flex;align-items:center;gap:4px;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:700;white-space:nowrap;line-height:1.6}
.pill .dot{width:7px;height:7px;border-radius:50%;background:currentColor}
.sev-C{background:#fde8e6;color:var(--c)}.sev-H{background:#fdebe1;color:var(--h)}
.sev-M{background:#fdf1d6;color:var(--m)}.sev-L{background:#e8f3e2;color:var(--l)}.sev-info{background:#eef1f5;color:var(--info)}
.who-Anyone{background:#e4ecff;color:#2742a8}.who-Developer{background:#f1e6ff;color:#5d2a9e}.who-QA{background:#ffe9f1;color:#8f1650}.who-Tool{background:#eef1f5;color:#47505e}
.wcag{background:#e6f3f3;color:#0b5555}
.qa{display:flex;gap:6px}
.qa button{min-height:36px;min-width:58px;padding:0 10px;font-size:13px;font-weight:600;border-radius:8px;border:1px solid #c9d1df;background:#fff;cursor:pointer}
.qa button:hover{background:#f3f6fc}
.qa button.on[data-v=pass]{background:#2f7d32;color:#fff;border-color:#2f7d32}
.qa button.on[data-v=fail]{background:#b42318;color:#fff;border-color:#b42318}
.qa button.on[data-v=na]{background:#56606f;color:#fff;border-color:#56606f}
.row.st-pass{background:#f4fbf3}.row.st-fail{background:#fff5f4}.row.st-na .c-main,.row.st-na .c-meta{opacity:.65}
.mark{display:none}
.row.st-pass .mark,.row.st-fail .mark,.row.st-na .mark{display:inline-flex}
body.plain .tcol{display:none}
@media(pointer:coarse){.qa button{min-height:44px}}
@media(max-width:899px){
  .row{grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"id id" "main main" "meta meta" "qa qa"}
  .c-id{grid-area:id}.c-main{grid-area:main}.c-meta{grid-area:meta}.qa{grid-area:qa}
  .qa button{flex:1;min-height:44px}
}
@media(max-width:599px){
  .row{margin:10px;border:1px solid var(--line);border-radius:10px;box-shadow:0 1px 2px rgba(20,30,60,.05)}
  .row:last-child{border-bottom:1px solid var(--line)}
  section.card>h2{font-size:16px}
}

.notes{padding:4px 18px 12px;color:#2b3445}
.notes .tw{overflow-x:auto}
table{border-collapse:collapse;width:100%}
th,td{text-align:left;padding:9px 12px;border-bottom:1px solid var(--line);vertical-align:top;font-size:14px}
th{background:#f8fafc;font-size:12px;text-transform:uppercase;letter-spacing:.03em;color:var(--muted)}
.notes table.ref{margin:8px 0;border:1px solid var(--line)}
.notes h3{font-size:15px;margin:14px 0 6px}
.legend{background:#fff;border-radius:var(--radius);margin:16px 0;box-shadow:var(--shadow)}
details.ref>summary{cursor:pointer;padding:12px 18px;font-weight:600;color:var(--accent);min-height:44px;display:flex;align-items:center}
.empty{padding:40px;text-align:center;color:var(--muted);background:#fff;border-radius:var(--radius);box-shadow:var(--shadow);margin:16px 0}
footer{color:var(--muted);font-size:12.5px;text-align:center;padding:30px 20px}
.print-only{display:none}
@media print{
  body{background:#fff}
  .toolbar,nav.toc,.qa,.tabs,.tabs-h,.guide,.scan,.soon,.checkbox-form,.skip,details.menu{display:none!important}
  .print-only{display:block}
  header.top{padding:12px 0;background:none;color:var(--ink)}header.top p.lead{color:var(--muted)}
  .logo{display:none}.stats{margin-top:0}
  section.card{box-shadow:none;border:1px solid var(--line)}section.card>h2{position:static}
  .row{break-inside:avoid;grid-template-columns:80px minmax(0,1fr) 220px;margin:0;border-radius:0;box-shadow:none}
}
</style>
</head>
<body>
<a class="skip" href="#q">Skip to the checklist search</a>
<header class="top"><div class="wrap">
  <div class="brand">
    <div class="brand-l">
      <span class="logo" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg></span>
      <div><h1>SiteProof QA checklist</h1>
      <p class="lead">Paste a website address to check it, or browse every check SiteProof runs below.</p></div>
    </div>
  </div>
  <form class="checkbox-form" id="checkForm" novalidate>
    <label for="checkUrl" class="ck-label">Check a website</label>
    <div class="ck-row">
      <input id="checkUrl" type="url" inputmode="url" autocomplete="url" placeholder="e.g. https://yourstore.com" required aria-describedby="checkNote checkErr">
      <button type="submit" class="ck-btn">Check site <span aria-hidden="true">→</span></button>
    </div>
    <p id="checkErr" class="ck-err" role="alert"></p>
    <p id="checkNote" class="ck-note"></p>
  </form>
</div></header>
<main class="wrap" id="main">
  <div class="stats" id="stats"></div>

  <h2 class="tabs-h" id="tabs-h">Pick your site type</h2>
  <div class="tabs" id="tabs" role="tablist" aria-labelledby="tabs-h"></div>
  <div id="guide" role="tabpanel" aria-labelledby="tabs-h"></div>

  <div class="toolbar" id="toolbar">
    <div class="tb-row">
      <div class="search" role="search">
        <label for="q" class="sr">Search the checklist</label>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
        <input id="q" type="search" placeholder="Search the checklist…" autocomplete="off">
      </div>
      <button type="button" class="btn" id="moreBtn" aria-expanded="false" aria-controls="more">
        <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 6h16M7 12h10M10 18h4"/></svg>
        More filters <span class="badge" id="moreBadge" hidden></span></button>
      <details class="menu" id="menu">
        <summary class="btn" aria-label="More actions" title="More actions"><span aria-hidden="true">⋯</span></summary>
        <div class="pop">
          <button id="csv" type="button">Export these checks (CSV)</button>
          <button id="reset" type="button" class="danger">Reset my QA marks</button>
        </div>
      </details>
    </div>
    <div id="urlhint" class="urlhint" role="status" hidden></div>
    <div class="chips" role="group" aria-label="Quick filters">
      <span class="chips-l">Quick filters:</span>
      <button type="button" class="chip" data-quick="crit" aria-pressed="false"><span class="ck" aria-hidden="true"></span>Critical &amp; high</button>
      <button type="button" class="chip" data-quick="anyone" aria-pressed="false"><span class="ck" aria-hidden="true"></span>Anyone can check</button>
      <button type="button" class="chip" data-quick="person" aria-pressed="false"><span class="ck" aria-hidden="true"></span>Needs a person</button>
    </div>
    <div class="more" id="more" hidden>
      <div><label for="fSec">Category</label><select id="fSec"><option value="">All categories</option></select></div>
      <div><label for="fPlat">Platform</label><select id="fPlat">
        <option value="">All platforms</option>
        <option value="WP">WordPress</option><option value="WC">WooCommerce</option>
        <option value="SH">Shopify</option><option value="MG">Magento</option>
        <option value="DR">Drupal</option><option value="JM">Joomla</option>
        <option value="BC">BigCommerce</option><option value="WX">Wix</option>
        <option value="SQ">Squarespace</option><option value="WF">Webflow</option>
        <option value="NONE">Other / custom site</option>
      </select></div>
      <div><label for="fSev">Severity</label><select id="fSev">
        <option value="">Any severity</option><option value="C">Critical</option><option value="H">High</option>
        <option value="M">Medium</option><option value="L">Low</option><option value="info">Info</option>
      </select></div>
      <div><label for="fAuto">How it's checked</label><select id="fAuto">
        <option value="">Any</option><option value="A">Fully automatic</option>
        <option value="P">Automatic, a person confirms</option><option value="M">Manual only</option>
      </select></div>
      <div><label for="fFix">Who fixes it</label><select id="fFix">
        <option value="">Anyone</option><option>Content editor</option><option>Designer</option>
        <option>Developer</option><option>Platform / app vendor</option><option>Client</option>
      </select></div>
      <div><label for="fWho">Who confirms it</label><select id="fWho">
        <option value="">Anyone</option><option value="Anyone">Anyone (non-technical)</option>
        <option value="QA">QA</option><option value="Developer">A developer</option><option value="Tool">Nobody — fully automatic</option>
      </select></div>
      <div><label for="fQa">My QA mark</label><select id="fQa">
        <option value="">Any</option><option value="open">Not checked yet</option>
        <option value="pass">Pass</option><option value="fail">Fail</option><option value="na">N/A</option>
      </select></div>
      <div><label for="fView">Detail</label><select id="fView">
        <option value="full">Full detail (QA / developer)</option><option value="plain">Plain view (PM / client)</option>
      </select></div>
    </div>
    <div class="result"><span id="count" aria-live="polite"></span>
      <button id="clear" type="button" class="linkbtn">Clear filters</button>
      <span id="qaText"></span>
    </div>
    <div class="progress" id="progress" role="img"></div>
  </div>

  <nav class="toc" id="toc" aria-label="Jump to a section"></nav>

  <details class="legend ref"><summary>About this checklist &amp; legend</summary><div class="notes">__INTRO__</div></details>

  <div id="list"></div>
  <div id="none" class="empty" hidden>No checks match these filters. <button type="button" class="linkbtn" id="clear2">Clear filters</button></div>
  <div id="ref"></div>
</main>
<footer>Generated from QA-CHECKLIST.md by build_html.py — edit the markdown, then re-run the script. QA marks are saved in this browser only.</footer>

<script>
/* The SiteProof scanner app. Empty = the scanner running on this computer (npm start in app/).
   Set it to the online address (e.g. 'https://siteproof.onrender.com') once it is deployed. */
const APP_URL = '';
const SCANNER = APP_URL || 'http://127.0.0.1:4310';

const SECTIONS = __SECTIONS__;
const CHECKS = __CHECKS__;
const KEY = 'website-check-qa-marks';
let marks = JSON.parse(localStorage.getItem(KEY) || '{}');
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

const PLAT = { WP:['WP'], WC:['WC','WP','EC'], SH:['SH','EC'], MG:['MG','EC'], DR:['DR'], JM:['JM'], BC:['BC','EC'], WX:['WX','EC'], SQ:['SQ','EC'], WF:['WF','EC'], NONE:[] };
const sevKey = s => { const c = (s||'').trim()[0]; return 'CHML'.includes(c) && c ? c : 'info'; };
const SEV_NAME = {C:'Critical',H:'High',M:'Medium',L:'Low',info:'Info'};
const AUTO_NAME = {A:'Fully automatic',P:'Auto + person confirms',M:'Manual only'};
const EFFORT_NAME = {Quick:'Quick fix',Medium:'Medium effort',Big:'Big job'};
const tokens = a => a.split(/[,\s]+/).filter(Boolean);
const quick = {crit:false, anyone:false, person:false};

$('#checkNote').textContent = APP_URL
  ? 'The check opens in a new tab and takes 1–6 minutes.'
  : 'The check opens in a new tab and takes 1–6 minutes. For now the scanner runs on the SiteProof computer (start it with npm start in the app folder).';
$('#checkForm').addEventListener('submit', e => {
  e.preventDefault();
  const input = $('#checkUrl'), err = $('#checkErr');
  let v = input.value.trim();
  if(v && !/^https?:\/\//i.test(v)) v = 'https://' + v;
  if(!looksLikeUrl(v)){
    err.textContent = v ? 'That doesn\u2019t look like a website address. Try something like https://yourstore.com' : 'Type a website address first.';
    input.setAttribute('aria-invalid','true'); input.focus(); return;
  }
  err.textContent = ''; input.removeAttribute('aria-invalid');
  window.open(`${SCANNER}/?url=${encodeURIComponent(v)}&start=1`, '_blank', 'noopener');
});
$('#checkUrl').addEventListener('input', () => { $('#checkErr').textContent = ''; $('#checkUrl').removeAttribute('aria-invalid'); });

function applies(c, plat){
  if(!plat) return true;
  const t = tokens(c.applies);
  return t.includes('All') || t.some(x => PLAT[plat].includes(x));
}
const looksLikeUrl = v => /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(v.trim());
function urlHint(){
  const v = $('#q').value.trim(), box = $('#urlhint');
  if(!looksLikeUrl(v)){ box.hidden = true; return; }
  const site = esc(v);
  box.innerHTML = `This box only searches the checklist. To check <b>${site}</b>, <a href="${esc(SCANNER)}/?url=${encodeURIComponent(v)}&start=1" target="_blank" rel="noopener">start the check →</a> or use the <b>Check a website</b> box at the top.`;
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
  const sevs = c.sev.split('/').map(x => sevKey(x));
  if($('#fSev').value && !sevs.includes($('#fSev').value)) return false;
  if(quick.crit && !sevs.some(s => s === 'C' || s === 'H')) return false;
  if(quick.anyone && !c.who.startsWith('Anyone')) return false;
  if(quick.person && !(c.auto === 'P' || c.auto === 'M')) return false;
  const f = $('#fQa').value, m = marks[c.id];
  if(f === 'open' && m) return false;
  if(f && f !== 'open' && m !== f) return false;
  return true;
}
function sevPills(s){
  if(s.trim()==='—' || !s.trim()) return '<span class="pill sev-info"><span class="dot" aria-hidden="true"></span>Info</span>';
  return s.split('/').map(x => { const k = sevKey(x); return `<span class="pill sev-${k}"><span class="dot" aria-hidden="true"></span>${SEV_NAME[k]}</span>`; }).join(' ');
}
function whoPill(w){
  const k = w.split(' ')[0];
  const label = k === 'Tool' ? 'Checked automatically' : k === 'Anyone' ? 'Anyone can confirm' : k === 'Developer' ? 'Developer confirms' : `${w} confirms`;
  return `<span class="pill who-${k}">${label}</span>`;
}

function stats(){
  const n = CHECKS.length, by = k => CHECKS.filter(c => c.auto === k).length;
  const crit = CHECKS.filter(c => c.sev.includes('C')).length;
  $('#stats').innerHTML = [
    [n,'checks in total'],[by('A'),'fully automatic'],[by('P'),'auto + person confirms'],
    [by('M'),'manual only'],[CHECKS.filter(c => c.who === 'Anyone').length,'anyone can confirm'],[crit,'critical if failed']
  ].map(([b,s]) => `<div class="stat"><b>${b}</b><span>${s}</span></div>`).join('');
}

function rowHtml(c){
  const m = marks[c.id] || '';
  const fix = c.fix !== '—' ? `Fix by <b>${esc(c.fix)}</b>` : '';
  const eff = c.effort !== '—' ? `<b>${EFFORT_NAME[c.effort] || esc(c.effort)}</b>` : '';
  const markName = {pass:'Marked pass',fail:'Marked fail',na:'Marked N/A'}[m] || '';
  return `<li class="row${m ? ' st-'+m : ''}" data-id="${c.id}">
    <div class="c-id">${c.id}${m ? ` <span class="sr">${markName}</span>` : ''}</div>
    <div class="c-main"><div class="c-head">${c.plain || c.check}</div>
      ${c.plain ? `<div class="c-tech">${c.check}</div>` : ''}
      ${c.rule ? `<div class="c-rule tcol">${c.rule}${c.wcag ? ` <span class="pill wcag">WCAG ${c.wcag}</span>` : ''}</div>` : ''}</div>
    <div class="c-meta">${sevPills(c.sev)} ${whoPill(c.who)}
      <div class="c-sm">${[fix, eff].filter(Boolean).join(' · ')}</div>
      <div class="c-sm tcol">${AUTO_NAME[c.auto] || esc(c.auto)} · Applies to <b>${esc(c.applies)}</b></div></div>
    <div class="qa" role="group" aria-label="QA mark for ${c.id}">${['pass','fail','na'].map(v => `<button type="button" data-v="${v}" class="${m===v?'on':''}" aria-pressed="${m===v}">${v==='na'?'N/A':v[0].toUpperCase()+v.slice(1)}</button>`).join('')}</div></li>`;
}

function render(){
  const list = $('#list'); list.innerHTML = '';
  let shown = 0;
  for(const sec of SECTIONS){
    if(!sec.count) continue;
    const rows = CHECKS.filter(c => c.section === sec.num && matches(c));
    if(!rows.length) continue;
    shown += rows.length;
    let lastSub = null, body = '', open = false;
    for(const c of rows){
      if(c.sub !== lastSub || !open){
        if(open) body += '</ul>';
        if(c.sub) body += `<h3 class="sub">${c.sub}</h3>`;
        body += '<ul class="checks">'; open = true;
      }
      lastSub = c.sub;
      body += rowHtml(c);
    }
    if(open) body += '</ul>';
    const el = document.createElement('section');
    el.className = 'card'; el.id = 's'+sec.num;
    el.setAttribute('aria-labelledby', 'h'+sec.num);
    el.innerHTML = `<h2 id="h${sec.num}"><span>${sec.num}. ${sec.name}</span><small>${rows.length === sec.count ? sec.count + ' checks' : rows.length + ' of ' + sec.count}</small></h2>
      ${body}
      ${sec.notes.trim() ? `<details class="ref"><summary>Notes for this section</summary><div class="notes">${sec.notes}</div></details>` : ''}`;
    list.appendChild(el);
  }
  $('#none').hidden = shown > 0;
  urlHint();
  $('#count').textContent = `Showing ${shown} of ${CHECKS.length} checks`;
  moreBadge();
  progress();
}

function moreBadge(){
  const n = ['#fSec','#fAuto','#fSev','#fFix','#fWho','#fQa'].filter(s => $(s).value).length
    + ($('#fPlat').value && $('#fPlat').value !== tab ? 1 : 0) + ($('#fView').value === 'plain' ? 1 : 0);
  const b = $('#moreBadge'); b.hidden = !n; b.textContent = n;
  $('#moreBtn').setAttribute('aria-label', n ? `More filters, ${n} active` : 'More filters');
}

function progress(){
  const n = CHECKS.length, cnt = v => CHECKS.filter(c => marks[c.id] === v).length;
  const p = cnt('pass'), f = cnt('fail'), na = cnt('na');
  $('#progress').innerHTML = `<i style="width:${p/n*100}%;background:#2f7d32"></i><i style="width:${f/n*100}%;background:#b42318"></i><i style="width:${na/n*100}%;background:#9aa3b2"></i>`;
  const t = `My QA marks: ${p} pass, ${f} fail, ${na} N/A, ${n-p-f-na} not checked`;
  $('#progress').title = t; $('#progress').setAttribute('aria-label', t);
  $('#qaText').textContent = (p || f || na) ? `· QA marks: ${p} pass, ${f} fail, ${na} N/A` : '';
}

/* Platform tabs */
const GUIDES = (SECTIONS.find(s => s.guides) || {}).guides || [];
const GUIDE_SEC = SECTIONS.find(s => s.guides);
const ICON = { WC:['WP','#21759b'], SH:['S','#3f6f26'], MG:['M','#b3401a'], DR:['D','#0a5f8f'], WX:['Wx','#111827'],
  SQ:['Sq','#2b2b2b'], WF:['Wf','#3340c4'], NONE:['&lt;/&gt;','#4a5568'] };
const ALL_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="#fff" aria-hidden="true"><rect x="2" y="2" width="5" height="5" rx="1.2"/><rect x="9" y="2" width="5" height="5" rx="1.2"/><rect x="2" y="9" width="5" height="5" rx="1.2"/><rect x="9" y="9" width="5" height="5" rx="1.2"/></svg>';
let tab = '';
function applicableCount(code){ return CHECKS.filter(c => applies(c, code)).length; }
function tabs(){
  const all = [{code:'', title:'All checks'}].concat(GUIDES);
  $('#tabs').innerHTML = all.map(g => {
    const [txt, bg] = g.code ? (ICON[g.code] || [g.code[0], '#4a5568']) : [ALL_ICON, '#1f2f6b'];
    const sel = g.code === tab;
    return `<button type="button" role="tab" id="tab-${g.code || 'ALL'}" data-code="${g.code}" aria-selected="${sel}" tabindex="${sel ? 0 : -1}" aria-controls="guide"><span class="ico" style="background:${bg}" aria-hidden="true">${txt}</span>${g.title}<span class="n"><span class="sr">, </span>${applicableCount(g.code)}<span class="sr"> checks</span></span></button>`;
  }).join('');
  $('#guide').setAttribute('aria-labelledby', 'tab-' + (tab || 'ALL'));
  const g = GUIDES.find(x => x.code === tab);
  $('#guide').innerHTML = g ? `<div class="guide">
      <h2>${g.title}: what to have ready</h2>
      <p class="g-sub">A basic scan needs only the site address. Everything else is optional and unlocks deeper checks. The checklist below is filtered to ${g.title}.</p>
      ${guideBody(g.html)}
      <details class="keynote ref"><summary>How SiteProof keeps passwords and keys safe</summary><div class="notes">${GUIDE_SEC.intro}</div></details>
      </div>` : '';
}
/* Put the "what to have ready" list and the numbered steps side by side on wide screens. */
function guideBody(h){
  const parts = h.split(/(?=<h3 class="g-h">)/);
  const ready = parts.filter(p => p.includes('class="ready"')).join('');
  const rest = parts.filter(p => !p.includes('class="ready"')).join('');
  return ready && rest ? `<div class="g-grid"><div>${ready}</div><div>${rest}</div></div>` : h;
}
function setTab(code, push){
  tab = code; $('#fPlat').value = code; tabs(); render();
  if(push) history.replaceState(null, '', code ? '#platform=' + code : location.pathname + location.search);
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button[data-code]'); if(b) setTab(b.dataset.code, true); });
$('#tabs').addEventListener('keydown', e => {
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
  const bs = [...$('#tabs').querySelectorAll('button')], i = bs.indexOf(document.activeElement);
  if(i < 0) return; e.preventDefault();
  const j = e.key === 'Home' ? 0 : e.key === 'End' ? bs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : bs.length - 1)) % bs.length;
  setTab(bs[j].dataset.code, true);
  $('#tabs').querySelectorAll('button')[j].focus();
});
window.addEventListener('hashchange', () => {
  const m = location.hash.match(/platform=([A-Z]+)/);
  if(m && GUIDES.some(g => g.code === m[1]) && m[1] !== tab) setTab(m[1], false);
});
$('#fPlat').addEventListener('input', () => { const v = $('#fPlat').value; tab = GUIDES.some(g => g.code === v) ? v : ''; tabs(); });

function toc(){
  const opts = $('#fSec');
  $('#toc').innerHTML = SECTIONS.map(s => {
    if(s.count){ opts.insertAdjacentHTML('beforeend', `<option value="${s.num}">${s.num}. ${s.name.replace(/<[^>]+>/g,'')}</option>`); }
    return `<a href="${s.guides ? '#tabs-h' : '#s' + s.num}">${s.num}. ${s.name.replace(/\(.*\)/,'').trim()} <span>${s.count || ''}</span></a>`;
  }).join('');
  $('#ref').innerHTML = SECTIONS.filter(s => !s.count).map(s =>
    `<section class="card${s.guides ? ' print-only' : ''}" id="s${s.num}"><h2><span>${s.num}. ${s.name}</span><small>reference</small></h2><div class="notes">${s.notes}</div></section>`).join('');
}

$('#list').addEventListener('click', e => {
  const b = e.target.closest('.qa button'); if(!b) return;
  const id = b.closest('[data-id]').dataset.id, v = b.dataset.v;
  if(marks[id] === v) delete marks[id]; else marks[id] = v;
  localStorage.setItem(KEY, JSON.stringify(marks));
  render();
  const again = document.querySelector(`[data-id="${CSS.escape(id)}"] button[data-v="${v}"]`);
  if(again) again.focus({preventScroll:true});
});
$$('.chip[data-quick]').forEach(ch => ch.addEventListener('click', () => {
  const k = ch.dataset.quick; quick[k] = !quick[k]; ch.setAttribute('aria-pressed', quick[k]); render();
}));
$('#moreBtn').onclick = () => {
  const open = $('#moreBtn').getAttribute('aria-expanded') !== 'true';
  $('#moreBtn').setAttribute('aria-expanded', open); $('#more').hidden = !open;
  if(open) $('#fSec').focus();
};
const FILTERS = ['#q','#fSec','#fPlat','#fAuto','#fSev','#fFix','#fWho','#fQa'];
FILTERS.forEach(s => $(s).addEventListener('input', render));
$('#fView').addEventListener('input', () => { document.body.classList.toggle('plain', $('#fView').value === 'plain'); moreBadge(); });
function clearFilters(){
  FILTERS.forEach(s => $(s).value = ''); $('#fPlat').value = tab;
  Object.keys(quick).forEach(k => quick[k] = false);
  $$('.chip[data-quick]').forEach(ch => ch.setAttribute('aria-pressed', 'false'));
  render();
}
$('#clear').onclick = clearFilters; $('#clear2').onclick = clearFilters;
const menu = $('#menu');
document.addEventListener('click', e => { if(menu.open && !menu.contains(e.target)) menu.open = false; });
menu.addEventListener('keydown', e => { if(e.key === 'Escape'){ menu.open = false; menu.querySelector('summary').focus(); } });
$('#reset').onclick = () => { menu.open = false; if(confirm('Clear every Pass / Fail / N/A mark?')){ marks = {}; localStorage.removeItem(KEY); render(); } };
$('#csv').onclick = () => {
  menu.open = false;
  const strip = h => h.replace(/<[^>]+>/g,'').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>');
  const q = v => `"${String(v).replace(/"/g,'""')}"`;
  const secName = n => strip((SECTIONS.find(s => s.num === n)||{}).name || '');
  const rows = [['ID','Category','Sub-group','Plain headline','Check','How / pass rule','WCAG','Auto','Severity','Fix by','Effort','Who confirms','Applies','QA status']]
    .concat(CHECKS.filter(matches).map(c => [c.id, secName(c.section), c.sub, strip(c.plain), strip(c.check), strip(c.rule), strip(c.wcag), c.auto, c.sev, c.fix, c.effort, c.who, c.applies, marks[c.id]||'']));
  const blob = new Blob(['\ufeff' + rows.map(r => r.map(q).join(',')).join('\n')], {type:'text/csv'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'website-check-qa.csv'; a.click();
};

/* Section headers stick just under the toolbar (the toolbar only sticks on wider screens). */
const tb = $('#toolbar');
function stickOffset(){
  const h = getComputedStyle(tb).position === 'sticky' ? tb.offsetHeight : 0;
  document.documentElement.style.setProperty('--tb', h + 'px');
}
if(window.ResizeObserver) new ResizeObserver(stickOffset).observe(tb);
window.addEventListener('resize', stickOffset);

stats(); toc();
{ const m = location.hash.match(/platform=([A-Z]+)/); setTab(m && GUIDES.some(g => g.code === m[1]) ? m[1] : '', false); }
stickOffset();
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
