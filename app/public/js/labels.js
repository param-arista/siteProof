// Plain-word labels, platform guides and manual-check steps (QA-CHECKLIST.md sections 11, 12, 15).

/** Status → plain words + pill class. `order` sorts results inside a section (problems first). */
export const STATUS = {
  fail: { label: 'Fail', order: 0 },
  error: { label: 'Tool error', order: 1, hint: 'The check itself crashed: a SiteProof bug, not a problem with the site.' },
  warn: { label: 'Warning', order: 2 },
  blocked: { label: "Couldn't test", order: 3, hint: 'Bot protection, a captcha, a login or a missing page stopped the check.' },
  manual: { label: 'Check by hand', order: 4, hint: 'A person needs to look at this.' },
  info: { label: 'Info', order: 5, hint: 'Recorded for reference; no pass or fail.' },
  pass: { label: 'Pass', order: 6 },
  platform_managed: { label: 'Platform-managed', order: 7, hint: 'The hosting platform controls this; the site owner can’t change it.' },
  na: { label: "Doesn't apply", order: 8 },
  not_run: { label: 'Not checked', order: 9, hint: 'Not in this release yet, or needs a server key that isn’t set.' },
};
export const statusLabel = (s) => STATUS[s]?.label ?? s;

export const SEVERITY = {
  C: { label: 'Critical', order: 0 },
  H: { label: 'High', order: 1 },
  M: { label: 'Medium', order: 2 },
  L: { label: 'Low', order: 3 },
  I: { label: 'Info', order: 4 },
};
export const sevLabel = (s) => SEVERITY[s]?.label ?? s;

export const EFFORT_ORDER = { Quick: 0, Medium: 1, Big: 2 };

export const LIGHT = {
  green: { label: 'Green', text: 'Good: only small things to fix' },
  amber: { label: 'Amber', text: 'Needs some work before launch' },
  red: { label: 'Red', text: 'Needs work: serious problems found' },
};

export const PLATFORM = {
  wordpress: 'WordPress',
  woocommerce: 'WooCommerce',
  shopify: 'Shopify',
  magento: 'Magento / Adobe Commerce',
  drupal: 'Drupal',
  joomla: 'Joomla',
  bigcommerce: 'BigCommerce',
  prestashop: 'PrestaShop',
  wix: 'Wix',
  squarespace: 'Squarespace',
  webflow: 'Webflow',
  custom: 'Custom / other',
};
export const platformName = (p) => PLATFORM[p] ?? (p ? String(p) : 'Unknown');

export const ENVIRONMENT = {
  live: 'Live site',
  staging: 'Staging copy',
  password: 'Password-protected',
  maintenance: 'Maintenance page',
  unknown: '',
};

/** Where to find the site / store password, per platform (checklist section 15). */
export const PASSWORD_HELP = {
  shopify: 'In the Shopify admin: Online Store → Preferences → Password protection. Copy the password shown there.',
  wix: 'In the Wix editor: Pages → the page’s settings → Permissions → Password holders. Use the password set there.',
  squarespace: 'In Squarespace: Settings → Site availability → Password protected (whole site), or the page’s settings → Page password. A “Private” site can’t be scanned: switch it to “Password protected” while scanning.',
  webflow: 'In Webflow: Site settings → password protection (whole site), or the page’s own settings.',
  wordpress: 'Usually set by a coming-soon or password plugin, or on the page itself (Visibility: Password protected). Ask the developer if you don’t have it.',
  woocommerce: 'Usually set by a coming-soon or password plugin, or on the page itself (Visibility: Password protected). Ask the developer if you don’t have it.',
  bigcommerce: 'BigCommerce: Settings → Store status (pre-launch password). Ask the store owner if you don’t have it.',
};
export const BASIC_HELP = 'Get them from whoever set up the staging site (hosting panel, .htaccess, Vercel / Netlify password protection).';
export const BYPASS_HELP = 'Most coming-soon plugins offer a bypass link in their settings, or let logged-in users through. Paste the bypass link below and SiteProof will scan that instead.';

/** Manual check guide (checklist section 11): steps anyone can follow. */
const MANUAL = {
  keyboard: { who: 'Anyone', steps: ['Click the address bar, then press Tab again and again.', 'Can you always see where you are?', 'Can you reach the menu, search, every button and the buy / contact button? Press Enter to use them.', 'Do you ever get stuck?'] },
  menus: { who: 'Anyone', steps: ['With Tab, open the menu, the cart drawer and any pop-up.', 'Does Esc close them?', 'After closing, are you back where you were?'] },
  taborder: { who: 'Anyone', steps: ['Look at the numbered tab-order screenshot.', 'Do the numbers go top to bottom, left to right, without jumping around?'] },
  media: { who: 'Anyone', steps: ['Play each video: are there captions and a pause button?', 'Does any sound start by itself, or anything flash?'] },
  screenreader: { who: 'QA (trained)', steps: ['Turn on VoiceOver (Mac: Cmd + F5) or NVDA (Windows, free).', 'Listen to the home page, a product / service page and a form.', 'Is everything announced with a sensible name?', 'Can you complete the main task?'] },
  hints: { who: 'Anyone', steps: ['Hover hints close with Esc and stay while you move onto them.', 'Login has no picture puzzle without another option.', 'The help / contact link is in the same place on each page.'] },
  owner: { who: 'Anyone', steps: ['Ask the client: did the “SiteProof QA test” message reach your inbox / CRM?'] },
  store: { who: 'Anyone', steps: ['Pick another size / colour: do price and photo change?', 'Open a sold-out product: is the button disabled?', 'Is the same currency used everywhere?', 'Are payment icons and return info near the buy button?'] },
  order: { who: 'QA', steps: ['Get the client’s OK first.', 'Buy the cheapest item (or use a 100% discount code).', 'Check the confirmation email arrives.', 'Refund the order in the store admin.'] },
  content: { who: 'Anyone', steps: ['Are phone, email and address the same in the header, footer and contact page?', 'Read the flagged spelling list: real mistakes or brand names?'] },
  look: { who: 'Anyone', steps: ['Does the “page not found” screen look like the site and offer a way back?', 'On a phone, does a sticky bar or chat button cover any text or button?'] },
};
const MANUAL_BY_ID = {
  'A11Y-07': 'keyboard', 'A11Y-08': 'menus', 'A11Y-20': 'taborder', 'A11Y-12': 'media', 'A11Y-28': 'media',
  'A11Y-14': 'screenreader', 'A11Y-23': 'hints', 'A11Y-26': 'hints', 'A11Y-27': 'hints', 'FORM-13': 'owner',
  'EC-02': 'store', 'EC-06': 'store', 'EC-07': 'store', 'EC-10': 'store', 'EC-13e': 'order',
  'FUN-08': 'content', 'FUN-14': 'content', 'HTTP-07': 'look', 'RES-08': 'look',
};
const DEV_STEPS = { who: 'Developer', steps: ['Follow the rule and the technical details below; this needs code or server access.'] };

/** Step-by-step instructions for a check, or null when the guide has none. */
export function manualSteps(result) {
  const key = MANUAL_BY_ID[result.id];
  if (key) return MANUAL[key];
  if (result.meta?.whoConfirms === 'Developer' && /^(SEC|SEO|PERF)-/.test(result.id)) return DEV_STEPS;
  return null;
}

/** "What a URL alone can't check" — shown as tick-boxes in every report. */
export const ALWAYS_MANUAL = [
  'The site owner’s own notification emails / CRM entries from forms (FORM-13), unless our QA inbox is added',
  'Real payments on the live site, and refunds of them (EC-13e)',
  'Logged-in areas, account pages, admin panel, B2B pricing',
  'Screen-reader experience and full keyboard journeys (A11Y-14)',
  'Content accuracy, tone, translations, legal wording',
  'Backups, server patching, admin passwords / 2FA, hosting access',
  'Pages not linked from anywhere (unless listed in the sitemap)',
];

/** Hover explanations for technical words (checklist section 12). */
export const GLOSSARY = {
  CLS: 'Page jumps while loading',
  LCP: 'How long the main content takes to appear',
  INP: 'How quickly the page reacts to a tap or click',
  TTFB: 'How long the server takes to start answering',
  HSTS: 'Browser always forced to use the secure version',
  CSP: 'A list of which scripts the site allows to run',
  SSL: 'The padlock: an encrypted connection',
  TLS: 'The padlock: an encrypted connection',
  DMARC: 'Stops others sending email pretending to be this domain',
  SPF: 'The list of servers allowed to send this domain’s email',
  DKIM: 'A digital signature on the domain’s emails',
  WCAG: 'The international accessibility standard',
  axe: 'The automatic accessibility testing engine',
  CVE: 'A publicly known security hole',
  alt: 'Alt text: a description of an image for people who can’t see it',
  CDN: 'A network that serves the site’s files from near the visitor',
  Lighthouse: 'Google’s page speed and quality test',
};

/** Score → plain word + tone for the start screens (Good / Needs work / Poor). */
export function scoreWord(score, light) {
  const tone = light === 'green' ? 'good' : light === 'amber' ? 'work' : light === 'red' ? 'poor'
    : typeof score !== 'number' ? null : score >= 80 ? 'good' : score >= 50 ? 'work' : 'poor';
  if (!tone) return null;
  return { tone, word: { good: 'Good', work: 'Needs work', poor: 'Poor' }[tone] };
}

/** Home page helper: what to have ready, per platform (checklist section 15, short version). */
export const PLATFORM_GUIDES = [
  { key: 'shopify', name: 'Shopify', ready: [
    'The store address: the live domain or store-name.myshopify.com.',
    'Store not launched yet? The store password: Shopify admin → Online Store → Preferences → Password protection.',
    'Testing a theme that isn’t live? Paste its preview link instead: Online Store → Themes → … → Preview → Share preview.',
  ] },
  { key: 'wordpress', name: 'WordPress', ready: [
    'The site address.',
    'Staging site with a login box? The username and password, from the hosting panel or the developer.',
    'Hidden by a coming-soon plugin? Paste the plugin’s bypass link (in the plugin’s settings).',
  ] },
  { key: 'magento', name: 'Magento', ready: [
    'The store address.',
    'Staging site with a login box? The username and password, from the hosting panel or the developer.',
  ] },
  { key: 'wix', name: 'Wix', ready: [
    'The site address: the custom domain, or the wixsite.com address.',
    'Password-protected pages? The page password: Editor → Pages → page settings → Permissions → Password holders.',
  ] },
  { key: 'squarespace', name: 'Squarespace', ready: [
    'The site address.',
    'Password-protected site? The password: Settings → Site availability → Password protected.',
    'A “Private” site can’t be checked: switch it to “Password protected” while checking.',
  ] },
  { key: 'webflow', name: 'Webflow', ready: [
    'The live site address (check the webflow.io copy separately if you need to).',
    'Password-protected site? The password: Site settings → password protection.',
  ] },
  { key: 'other', name: 'Other', ready: [
    'The site address. Works for custom builds, headless stores, BigCommerce, Joomla, PrestaShop and more.',
    'Staging site with a login box? The username and password, from the hosting or the developer.',
  ] },
];

/** Error message → friendly suggestions for the "couldn't check" screen. */
export function errorTips(message) {
  const m = String(message ?? '');
  if (/bot|captcha|cloudflare|challenge|firewall|robot|human|forbidden|403/i.test(m)) return [
    'Ask the site owner or developer to let SiteProof through the bot protection for a short while.',
    'Check a staging copy of the site instead, if there is one.',
    'Try again in a few minutes: some protection relaxes after a while.',
  ];
  if (/answer|find|check the address|resolve|ENOTFOUND|timed? ?out|timeout|refused|reach/i.test(m)) return [
    'Check the address is spelled correctly.',
    'Open the address in your browser to make sure the site is up.',
    'Try again in a minute.',
  ];
  if (/private|internal|local|not allowed|public/i.test(m)) return [
    'SiteProof only checks sites that are reachable on the public internet.',
    'For a site on your own computer or office network, ask a developer to put a staging copy online.',
  ];
  return ['Try again in a minute.', 'If it keeps happening, send the address and this message to the SiteProof team.'];
}
