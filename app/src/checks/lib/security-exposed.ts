/**
 * SEC-20..34: content markers that prove an exposed file is the real thing
 * (not a catch-all page), plus spam / debug patterns. Pure — no network.
 * Nothing here returns secret values: at most a key NAME or a count.
 */

export type Marker = (body: string, headers: Record<string, string>) => boolean;

const isHtml = (body: string, h: Record<string, string>) =>
  /text\/html/i.test(h['content-type'] ?? '') || /^\s*<(!doctype|html|head|body)/i.test(body);

export const markers = {
  gitHead: (b: string) => /^ref:\s*refs\//.test(b.trim()) || /^[0-9a-f]{40}\s*$/.test(b.trim()),
  gitConfig: (b: string) => /^\s*\[core\]/m.test(b) && /repositoryformatversion/.test(b),
  svnEntries: (b: string) => /^\s*(\d{1,2}\s*\n|dir\s*\n)/.test(b) || /svn:\/\/|<wc-entries/.test(b),
  svnWcDb: (b: string) => b.startsWith('SQLite format 3'),
  env: (b: string, h: Record<string, string>) => !isHtml(b, h) && envKeyNames(b).length >= 2,
  dsStore: (b: string) => b.includes('Bud1'),
  zip: (b: string) => b.startsWith('PK\u0003\u0004'),
  gzip: (b: string) => (b.charCodeAt(0) === 0x1f && b.charCodeAt(1) === 0xfffd && b.charCodeAt(2) === 0x08),
  sql: (b: string, h: Record<string, string>) => !isHtml(b, h) && /(CREATE TABLE|INSERT INTO|-- MySQL dump|-- PostgreSQL database dump|DROP TABLE IF EXISTS)/i.test(b),
  phpSource: (b: string, h: Record<string, string>) => !isHtml(b, h) && /<\?php/.test(b) && /(DB_PASSWORD|DB_NAME|define\s*\(|\$[a-z_]+\s*=)/i.test(b),
  dirListing: (b: string) => /<title>\s*Index of \//i.test(b) || /<h1>\s*Index of \//i.test(b) || /Directory listing for \//i.test(b) || /\[To Parent Directory\]/i.test(b),
  phpinfo: (b: string) => /<title>\s*phpinfo\(\)\s*<\/title>/i.test(b) || (/PHP Version/i.test(b) && /PHP License|Configuration File \(php\.ini\)/i.test(b)),
  wpReadme: (b: string) => /WordPress/i.test(b) && /<title>[^<]*ReadMe/i.test(b),
  wpLicense: (b: string) => /WordPress - Web publishing software/i.test(b),
  phpLog: (b: string, h: Record<string, string>) => !isHtml(b, h) && /PHP (Notice|Warning|Fatal error|Deprecated|Parse error)/.test(b),
  drupalChangelog: (b: string, h: Record<string, string>) => !isHtml(b, h) && /^\s*Drupal \d+\.\d+/m.test(b),
  drupalInstall: (b: string) => /Drupal/i.test(b) && /(Choose language|Choose profile|install\.php|Drupal already installed)/i.test(b),
  drupalUpdate: (b: string) => /Drupal database update/i.test(b),
  magentoAdmin: (b: string) => /(Magento Admin|adminhtml|Welcome, please sign in|admin__field)/i.test(b) && /(login|sign in)/i.test(b),
  magentoDownloader: (b: string) => /Magento Connect Manager|Magento Downloader/i.test(b),
  magentoEnv: (b: string, h: Record<string, string>) => !isHtml(b, h) && /<\?php/.test(b) && /('crypt'|'db'|'backend')/.test(b),
  magentoLocalXml: (b: string) => /<config>/i.test(b) && /<crypt>|<connection>/i.test(b),
  magentoLog: (b: string, h: Record<string, string>) => !isHtml(b, h) && /main\.(CRITICAL|ERROR|INFO|DEBUG)|report\.CRITICAL/.test(b),
  joomlaManifest: (b: string) => /<extension[^>]*>/i.test(b) && /joomla/i.test(b) && /<version>/i.test(b),
} satisfies Record<string, Marker>;

/** KEY names from a .env-style file (values are dropped). */
export function envKeyNames(body: string): string[] {
  const names: string[] = [];
  for (const line of body.split(/\r?\n/).slice(0, 200)) {
    const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]{1,63})\s*=/.exec(line);
    if (m) names.push(m[1]);
  }
  return names;
}

export function joomlaVersion(body: string): string | undefined {
  return /<version>\s*([\d.]+)\s*<\/version>/i.exec(body)?.[1];
}

export function drupalChangelogVersion(body: string): string | undefined {
  return /^\s*Drupal (\d+\.\d+(?:\.\d+)?)/m.exec(body)?.[1];
}

/** SEC-23: debug output / stack trace patterns, with a short name for each. */
export const DEBUG_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'PHP error', re: /<b>(Fatal error|Parse error|Warning|Notice|Deprecated)<\/b>:\s/ },
  { name: 'PHP error', re: /\b(PHP )?(Fatal error|Parse error): .{0,200} in \/[^\s<]+\.php on line \d+/ },
  { name: 'PHP warning', re: /\bWarning: [a-z_]+\(\).{0,200} in \/[^\s<]+\.php on line \d+/ },
  { name: 'Stack trace', re: /Stack trace:\s*(?:<br\s*\/?>\s*)?#0 / },
  { name: 'Python traceback', re: /Traceback \(most recent call last\):/ },
  { name: 'phpinfo() page', re: /<title>\s*phpinfo\(\)\s*<\/title>/i },
  { name: 'Laravel / Whoops debug page', re: /Whoops! There was an error|Illuminate\\[A-Z][a-zA-Z]+\\/ },
  { name: 'Symfony debug page', re: /Symfony\\Component\\[A-Z]|sf-toolbar|Symfony Exception/ },
  { name: 'Django debug page', re: /You're seeing this error because you have <code>DEBUG = True<\/code>/ },
  { name: 'ASP.NET error page', re: /Server Error in '\/' Application|Exception Details:\s*System\./ },
  { name: 'Rails error page', re: /Action Controller: Exception caught/ },
  { name: 'Java stack trace', re: /\bat (java|javax|org\.springframework|org\.apache)\.[\w.$]+\([\w]+\.java:\d+\)/ },
  { name: 'SQL error', re: /You have an error in your SQL syntax|SQLSTATE\[[0-9A-Z]{5}\]|mysql_fetch_(array|assoc)\(\)|pg_query\(\): Query failed/ },
  { name: 'Magento exception', re: /Exception #0 \(Magento\\|Magento\\Framework\\Exception\\/ },
  { name: 'Node.js stack trace', re: /\bat [\w.<>]+ \(\/(?:[\w.-]+\/)+[\w.-]+\.js:\d+:\d+\)/ },
];

export function findDebugOutput(html: string): { name: string; snippet: string } | null {
  for (const p of DEBUG_PATTERNS) {
    const m = p.re.exec(html);
    if (m) {
      const start = Math.max(0, m.index - 40);
      return { name: p.name, snippet: html.slice(start, m.index + 160).replace(/^[^<]*>/, '').replace(/<[^>]*$/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
    }
  }
  return null;
}
