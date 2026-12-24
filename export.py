#!/usr/bin/env python3
"""Export the QA checklist to Excel and PDF.

    python3 export.py

Writes, next to this script:
  QA-CHECKLIST.xlsx  — one row per check, QA status drop-down, notes column,
                       summary sheet with live counts per category.
  QA-CHECKLIST.pdf   — landscape print of the HTML view (runs build_html.py
                       first, then prints with headless Google Chrome).
QA-CHECKLIST.md stays the master copy.
"""
import html
import re
import shutil
import subprocess
import sys
from pathlib import Path

from openpyxl import Workbook
from openpyxl.formatting.rule import CellIsRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

import build_html

HERE = Path(__file__).resolve().parent
XLSX = HERE / "QA-CHECKLIST.xlsx"
PDF = HERE / "QA-CHECKLIST.pdf"
CHROME_PATHS = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "google-chrome", "chromium", "chromium-browser",
]

AUTO = {"A": "A — Automatic", "P": "P — Auto + person confirms", "M": "M — Manual"}
SEV = {"C": "Critical", "H": "High", "M": "Medium", "L": "Low"}
SEV_FILL = {"Critical": "FDE8E6", "High": "FDEBE1", "Medium": "FDF3DC", "Low": "E8F3E2", "Info": "EEF1F5"}
SEV_FONT = {"Critical": "B42318", "High": "C4320A", "Medium": "A15C07", "Low": "3E6E2F", "Info": "5B6575"}
STATUSES = ["Pass", "Fail", "N/A", "Blocked", "Platform-managed", "Not checked"]


def plain(fragment):
    return html.unescape(re.sub(r"<[^>]+>", "", fragment)).strip()


def severity(raw):
    parts = [p.strip() for p in raw.split("/") if p.strip()]
    names = [SEV.get(p[0], "Info") for p in parts if p != "—"]
    return " / ".join(names) or "Info"


def build_xlsx(sections, checks):
    wb = Workbook()
    thin = Side(style="thin", color="E3E7EE")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    head_fill = PatternFill("solid", fgColor="1F2F6B")
    head_font = Font(bold=True, color="FFFFFF")
    wrap = Alignment(wrap_text=True, vertical="top")
    sec_name = {s["num"]: f'{s["num"]}. {plain(s["name"])}' for s in sections}
    categories = [sec_name[s["num"]] for s in sections if s["count"]]

    # ---- Checklist -------------------------------------------------------
    ws = wb.active
    ws.title = "Checklist"
    cols = [("ID", 11), ("Category", 24), ("Sub-group", 16), ("Plain headline", 38),
            ("Check", 26), ("How / pass rule", 55), ("WCAG", 16), ("Automation", 18),
            ("Who confirms", 14), ("Severity", 13), ("Fix by", 18), ("Effort", 10),
            ("Applies to", 14), ("QA status", 17), ("Page / URL tested", 30),
            ("Notes / evidence", 40)]
    names = [n for n, _ in cols]
    L = lambda name: get_column_letter(names.index(name) + 1)
    SEVC, STC = L("Severity"), L("QA status")
    for i, (name, width) in enumerate(cols, 1):
        c = ws.cell(row=1, column=i, value=name)
        c.fill, c.font, c.border = head_fill, head_font, border
        c.alignment = Alignment(vertical="center", wrap_text=True)
        ws.column_dimensions[get_column_letter(i)].width = width
    ws.row_dimensions[1].height = 24

    for r, chk in enumerate(checks, 2):
        sev = severity(chk["sev"])
        row = [chk["id"], sec_name[chk["section"]], plain(chk["sub"]), plain(chk["plain"]),
               plain(chk["check"]), plain(chk["rule"]), plain(chk["wcag"]),
               AUTO.get(chk["auto"], chk["auto"]), chk["who"], sev, chk["fix"], chk["effort"],
               chk["applies"], "Not checked", "", ""]
        for i, v in enumerate(row, 1):
            c = ws.cell(row=r, column=i, value=v)
            c.alignment, c.border = wrap, border
        ws.cell(row=r, column=1).font = Font(bold=True, name="Menlo", size=10)
        ws.cell(row=r, column=4).font = Font(bold=True)
        key = sev.split(" / ")[0]
        sc = ws.cell(row=r, column=names.index("Severity") + 1)
        sc.fill = PatternFill("solid", fgColor=SEV_FILL[key])
        sc.font = Font(bold=True, color=SEV_FONT[key])

    last = len(checks) + 1
    dv = DataValidation(type="list", formula1='"' + ",".join(STATUSES) + '"', allow_blank=True)
    dv.add(f"{STC}2:{STC}{last}")
    ws.add_data_validation(dv)
    status_rng = f"{STC}2:{STC}{last}"
    for value, fill, font in [("Pass", "DFF3DC", "2F7D32"), ("Fail", "FDE2DF", "B42318"),
                              ("N/A", "EEF1F5", "5B6575"), ("Blocked", "FFF1D6", "A15C07"),
                              ("Platform-managed", "E4ECFF", "2742A8")]:
        ws.conditional_formatting.add(status_rng, CellIsRule(
            operator="equal", formula=[f'"{value}"'],
            fill=PatternFill("solid", fgColor=fill), font=Font(bold=True, color=font)))
    ws.freeze_panes = "E2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(cols))}{last}"
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_title_rows = "1:1"

    # ---- Summary ---------------------------------------------------------
    sm = wb.create_sheet("Summary", 0)
    sm.column_dimensions["A"].width = 40
    for col in "BCDEFGHI":
        sm.column_dimensions[col].width = 13
    sm["A1"] = "SiteProof — QA checklist"
    sm["A1"].font = Font(bold=True, size=16, color="1F2F6B")
    for i, label in enumerate(["Site URL", "Platform detected", "Environment (live / staging)",
                               "Tested by", "Date"], 3):
        sm.cell(row=i, column=1, value=label).font = Font(bold=True)
        cell = sm.cell(row=i, column=2)
        cell.border = Border(bottom=Side(style="thin", color="9AA3B2"))
        sm.merge_cells(start_row=i, start_column=2, end_row=i, end_column=6)

    hdr_row = 9
    heads = ["Category", "Checks", "Pass", "Fail", "N/A", "Blocked", "Platform-managed", "Not checked", "% done"]
    for i, h in enumerate(heads, 1):
        c = sm.cell(row=hdr_row, column=i, value=h)
        c.fill, c.font, c.border = head_fill, head_font, border
    rng_cat = f"Checklist!$B$2:$B${last}"
    rng_st = f"Checklist!${STC}$2:${STC}${last}"
    r = hdr_row
    for r, cat in enumerate(categories, hdr_row + 1):
        sm.cell(row=r, column=1, value=cat)
        sm.cell(row=r, column=2, value=f'=COUNTIF({rng_cat},A{r})')
        for col, st in zip(range(3, 9), STATUSES):
            sm.cell(row=r, column=col, value=f'=COUNTIFS({rng_cat},$A{r},{rng_st},"{st}")')
        sm.cell(row=r, column=9, value=f'=IF(B{r}=0,0,(B{r}-H{r})/B{r})').number_format = "0%"
        for col in range(1, 10):
            sm.cell(row=r, column=col).border = border
    tot = r + 1
    sm.cell(row=tot, column=1, value="Total").font = Font(bold=True)
    for col in range(2, 9):
        L = get_column_letter(col)
        sm.cell(row=tot, column=col, value=f"=SUM({L}{hdr_row + 1}:{L}{r})").font = Font(bold=True)
    sm.cell(row=tot, column=9, value=f"=IF(B{tot}=0,0,(B{tot}-H{tot})/B{tot})").number_format = "0%"
    for col in range(1, 10):
        sm.cell(row=tot, column=col).border = border
        sm.cell(row=tot, column=col).fill = PatternFill("solid", fgColor="F1F4FA")

    crit = tot + 2
    sm.cell(row=crit, column=1, value="Critical checks failed").font = Font(bold=True, color="B42318")
    sm.cell(row=crit, column=2, value=f'=COUNTIFS(Checklist!${SEVC}$2:${SEVC}${last},"Critical*",{rng_st},"Fail")')
    sm.cell(row=crit + 1, column=1, value="High checks failed").font = Font(bold=True, color="C4320A")
    sm.cell(row=crit + 1, column=2, value=f'=COUNTIFS(Checklist!${SEVC}$2:${SEVC}${last},"High*",{rng_st},"Fail")')
    sm.cell(row=crit + 3, column=1,
            value="Set each check's QA status on the Checklist sheet; these counts update by themselves.").font = Font(italic=True, color="5B6575")

    # ---- Legend ----------------------------------------------------------
    lg = wb.create_sheet("Legend")
    lg.column_dimensions["A"].width = 30
    lg.column_dimensions["B"].width = 90
    rows = [("Automation", ""), *[(v, d) for v, d in [
        ("A — Automatic", "The tool decides pass / fail by itself."),
        ("P — Auto + person confirms", "The tool flags it; QA confirms."),
        ("M — Manual", "Can't be automated; QA does it by hand.")]],
        ("", ""), ("Severity (if it fails)", ""),
        ("Critical", "Site broken, data exposed, or invisible to Google — fix before launch."),
        ("High", "Real user, SEO or security impact — fix soon."),
        ("Medium", "Should be fixed."), ("Low", "Nice to fix."), ("Info", "Recorded, no pass / fail."),
        ("", ""), ("Applies to", ""),
        ("All", "Every site"), ("WP / WC", "WordPress / WooCommerce"), ("SH", "Shopify"),
        ("MG", "Magento"), ("DR", "Drupal"), ("JM", "Joomla"), ("BC", "BigCommerce"),
        ("WX", "Wix"), ("SQ", "Squarespace"), ("WF", "Webflow"),
        ("EC", "Any e-commerce site"),
        ("", ""), ("Fix by", ""),
        ("Content editor", "Text, images, pages — no code needed."),
        ("Designer", "Colours, sizes, layout, focus styles."),
        ("Developer", "Code, server, DNS, platform settings."),
        ("Platform / app vendor", "A Shopify / Wix app or the hosting company has to change it."),
        ("Client", "A business decision or account (domain renewal, plan, payment gateway)."),
        ("", ""), ("Effort", ""),
        ("Quick", "Minutes to an hour."), ("Medium", "A few hours to a day."), ("Big", "More than a day, or a project."),
        ("", ""), ("Who confirms (P / M checks)", ""),
        ("Anyone", "No technical knowledge needed — steps in the HTML / PDF section 11."),
        ("QA / QA (trained)", "QA tester; screen-reader checks need some training."),
        ("Developer", "Needs code or server access."), ("Tool", "Fully automatic."),
        ("", ""), ("QA status", ""),
        ("Pass / Fail / N/A", "Result of the check on this site."),
        ("Blocked", "Couldn't be tested (bot protection, captcha, login needed, page missing)."),
        ("Platform-managed", "Hosted platform (Shopify, Wix …) controls it; the client can't change it — info, not Fail."),
        ("Not checked", "Not done yet.")]
    for i, (a, b) in enumerate(rows, 1):
        ca, cb = lg.cell(row=i, column=1, value=a), lg.cell(row=i, column=2, value=b)
        if a and not b:
            ca.font = Font(bold=True, size=12, color="1F2F6B")
        elif a in SEV_FILL:
            ca.fill = PatternFill("solid", fgColor=SEV_FILL[a])
            ca.font = Font(bold=True, color=SEV_FONT[a])
        cb.alignment = Alignment(wrap_text=True)

    # ---- Platform guides ------------------------------------------------
    gsec = next((x for x in sections if x.get("guides")), None)
    if gsec:
        gs = wb.create_sheet("Platform guides", 1)
        widths = [30, 22, 48, 80]
        for i, w in enumerate(widths, 1):
            gs.column_dimensions[get_column_letter(i)].width = w
        row = 1
        gs.cell(row=row, column=1, value="Platform guides — what to have ready, and how to run SiteProof").font = Font(bold=True, size=16, color="1F2F6B")
        row += 2

        def joined(lines):
            """Merge wrapped paragraph / list lines into one line each."""
            out = []
            for line in lines:
                t = line.strip()
                block = (not t or t.startswith("|") or t == "---" or re.match(r"^\d+\.\s", t)
                         or (t.startswith("**") and t.endswith("**")))
                if not block and out and out[-1].strip() and not out[-1].strip().startswith("|") \
                        and not (out[-1].strip().startswith("**") and out[-1].strip().endswith("**")):
                    out[-1] = out[-1].rstrip() + " " + t
                else:
                    out.append(line)
            return out

        def write_md(lines, row):
            for line in joined(lines):
                t = line.strip()
                if not t or t == "---" or build_html.is_sep(t):
                    continue
                if t.startswith("|"):
                    cells = [plain(build_html.inline(c)) for c in build_html.split_row(t)]
                    header = cells[0] in ("Item", "Rule")
                    for i, v in enumerate(cells, 1):
                        c = gs.cell(row=row, column=i, value=v)
                        c.alignment, c.border = wrap, border
                        if header:
                            c.fill, c.font = head_fill, head_font
                elif t.startswith("**") and t.endswith("**"):
                    gs.cell(row=row, column=1, value=plain(build_html.inline(t))).font = Font(bold=True, color="33415C")
                elif re.match(r"^\d+\.\s", t):
                    gs.cell(row=row, column=1, value=t.split(".", 1)[0] + ".").alignment = Alignment(horizontal="right", vertical="top")
                    c = gs.cell(row=row, column=2, value=plain(build_html.inline(t.split(".", 1)[1].strip())))
                    c.alignment = wrap
                    gs.merge_cells(start_row=row, start_column=2, end_row=row, end_column=4)
                elif line.startswith((" ", "\t")) and row > 1:
                    prev = gs.cell(row=row - 1, column=2)
                    prev.value = (prev.value or "") + " " + plain(build_html.inline(t))
                    continue
                else:
                    c = gs.cell(row=row, column=1, value=plain(build_html.inline(t)))
                    c.alignment = wrap
                    gs.merge_cells(start_row=row, start_column=1, end_row=row, end_column=4)
                row += 1
            return row

        row = write_md(gsec["intro_md"], row) + 1
        for g in gsec["guides"]:
            c = gs.cell(row=row, column=1, value=g["title"])
            c.font = Font(bold=True, size=14, color="FFFFFF")
            for i in range(1, 5):
                gs.cell(row=row, column=i).fill = PatternFill("solid", fgColor="3557D6")
            row = write_md(g["md"], row + 1) + 1

    wb.save(XLSX)
    print(f"Wrote {XLSX.name}: {len(checks)} checks")


def build_pdf():
    chrome = next((p for p in CHROME_PATHS if Path(p).exists() or shutil.which(p)), None)
    if not chrome:
        print("Skipped PDF: Google Chrome / Chromium not found", file=sys.stderr)
        return
    page = build_html.OUT.read_text(encoding="utf-8")
    page = page.replace('<details class="ref">', '<details class="ref" open>')
    page = page.replace('<details class="legend ref">', '<details class="legend ref" open>')
    page = page.replace("</style>", """
@page{size:A4 landscape;margin:10mm}
@media print{
  header.top{padding:0 0 6px}header.top p{display:none}
  .stats{grid-template-columns:repeat(6,minmax(0,1fr))!important}
  .stat{box-shadow:none;border:1px solid #e3e7ee;padding:8px 12px}
  th,td{padding:5px 8px;font-size:11px}
  section.card{break-inside:auto}tr{break-inside:avoid}thead{display:table-header-group}
  details summary{display:none}footer{display:none}
  th:last-child{width:70px}
  body.plain .tcol{display:table-cell}
}
</style>""")
    tmp = HERE / ".print.html"
    tmp.write_text(page, encoding="utf-8")
    try:
        subprocess.run([chrome, "--headless=new", "--disable-gpu", "--no-pdf-header-footer",
                        "--virtual-time-budget=3000", f"--print-to-pdf={PDF}", tmp.as_uri()],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        print(f"Wrote {PDF.name}")
    finally:
        tmp.unlink(missing_ok=True)


def main():
    build_html.main()
    _, _, sections, checks = build_html.parse(build_html.SRC.read_text(encoding="utf-8"))
    build_xlsx(sections, checks)
    build_pdf()


if __name__ == "__main__":
    main()
