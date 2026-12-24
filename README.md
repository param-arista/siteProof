# SiteProof

QA tool: paste a website URL, it detects the platform (WordPress, Shopify,
Magento, Drupal, …) and runs every automatic check that applies — security,
SEO, performance, accessibility, broken links, responsive layout, tracking and
e-commerce flow — then produces one report.

Status: planning. Development hasn't started.

## Files

- `QA-CHECKLIST.md` — the checklist / spec (master copy; edit this one).
- `QA-CHECKLIST.html` — the same checklist with search, filters, Pass / Fail /
  N/A marks and CSV export. Open it in a browser.
- `build_html.py` — regenerates the HTML from the markdown:

  ```bash
  python3 build_html.py
  ```
- `QA-CHECKLIST.xlsx` — Excel version for QA: one row per check, QA status
  drop-down, notes column, Summary sheet with live counts per category.
- `QA-CHECKLIST.pdf` — print / share version (A4 landscape).
- `export.py` — regenerates the HTML, Excel and PDF in one go (needs
  `openpyxl` and Google Chrome):

  ```bash
  python3 export.py
  ```
