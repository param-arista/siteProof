# SiteProof

QA tool: paste a website URL, it detects the platform (WordPress, Shopify,
Magento, Drupal, …) and runs every automatic check that applies — security,
SEO, performance, accessibility, broken links, responsive layout, tracking and
e-commerce flow — then produces one report.

Status: planning. Development hasn't started.

## Files

- `QA-CHECKLIST.md` — the checklist / spec (master copy; edit this one).
- `QA-CHECKLIST.html` — the same checklist with a tab per platform (what to
  have ready, how to get passwords / keys, steps to run SiteProof), search,
  filters, Pass / Fail / N/A marks and CSV export. Live at
  https://siteproof-weld-kappa.vercel.app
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

## The SiteProof app (phase 1)

The scanner lives in `app/`: paste a URL and get the phase-1 checks (detection, HTTP, passive security, SEO, speed, accessibility, content, forms, responsive, browsers and devices) as a report with PM / QA / Developer views and PDF / CSV / JSON export.

```bash
cd app
npm install
npm start                # http://127.0.0.1:4310
npm run scan -- https://example.com --pages 5      # command line
npm test                 # unit tests
```

- Needs Node 24 and Google Chrome. For Firefox / Safari (WebKit) checks: `npx playwright install firefox webkit`.
- Set `SITEPROOF_SECRET` (32+ random characters) so saved site passwords survive restarts. Optional server keys: `PAGESPEED_API_KEY`, `SAFE_BROWSING_API_KEY`, `WPSCAN_API_TOKEN`.
- Passwords for locked sites (staging login, Shopify store password…) are kept only in an encrypted HttpOnly cookie in the tester's browser, never on the server.
- Scans are passive: no form is ever submitted, no attack payloads, no logins tried.
- The app can't run on Vercel (it drives real browsers); use `app/Dockerfile` on any container host.
- **Render:** Dashboard → New → Blueprint → this repo (uses `render.yaml`). On the free / 512 MB plan `SITEPROOF_LOW_MEMORY=1` runs one scan at a time, pages one by one, no Lighthouse, Chrome only (no Firefox / Safari engine). A 2 GB plan can drop that variable to get everything. The free plan sleeps after 15 minutes idle (first visit then takes about a minute) and forgets past scans on restart.
- A site's bot protection (Vercel / Cloudflare challenge) blocks the scan — allow-list SiteProof or pause the challenge while testing.
