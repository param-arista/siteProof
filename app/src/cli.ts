/**
 * Command-line scan, for developers and agents:
 *   npm run scan -- <url> [--pages N] [--no-lighthouse] [--user U --pass P] [--password X]
 * Prints a status summary; the full record is saved under data/scans/<id>/scan.json.
 */
import { closeSharedBrowser } from './core/browser.js';
import { newScanRecord, runScan } from './core/scan.js';
import { saveScan } from './core/store.js';
import type { AccessSecrets } from './core/types.js';

const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const url = args.find((a) => !a.startsWith('--') && !['--pages', '--user', '--pass', '--password', '--only'].includes(args[args.indexOf(a) - 1] ?? ''));
if (!url) { console.error('usage: npm run scan -- <url> [--pages N] [--no-lighthouse] [--only PREFIX]'); process.exit(1); }

const secrets: AccessSecrets = {};
if (flag('--user') !== undefined) { secrets.basicUser = flag('--user'); secrets.basicPass = flag('--pass') ?? ''; }
if (flag('--password')) secrets.sitePassword = flag('--password');

const rec = newScanRecord(url);
await runScan(rec, secrets, { maxPages: Number(flag('--pages') ?? 5), lighthouse: !args.includes('--no-lighthouse') }, {
  update: saveScan,
  log: (m) => { if (process.env.DEBUG) console.error(m); },
});
await closeSharedBrowser();

if (rec.state !== 'done') {
  console.log(JSON.stringify({ state: rec.state, error: rec.error, access: rec.access }, null, 2));
  process.exit(rec.state === 'error' ? 1 : 0);
}
const only = flag('--only');
console.log(`Scan ${rec.id}: ${rec.detection?.platform}, score ${rec.summary?.score}, pages ${rec.pages.length}`);
for (const r of rec.results) {
  if (only && !r.id.startsWith(only)) continue;
  if (!only && (r.status === 'not_run' || r.status === 'na')) continue;
  console.log(`${r.id.padEnd(8)} ${r.status.padEnd(16)} ${r.message}`);
}
console.log(`Saved: data/scans/${rec.id}/scan.json`);
// Module timers, keep-alive sockets and browser children must not keep the CLI alive.
process.exit(0);
