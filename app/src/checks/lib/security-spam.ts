/**
 * SEC-17: spam / injected content heuristics. Pure — takes HTML strings.
 */
import * as cheerio from 'cheerio';

export const SPAM_KEYWORDS: { word: string; re: RegExp; group: 'pharma' | 'casino' | 'adult' | 'loan' | 'fake' }[] = [
  { word: 'viagra', re: /\bviagra\b/i, group: 'pharma' },
  { word: 'cialis', re: /\bcialis\b/i, group: 'pharma' },
  { word: 'levitra', re: /\blevitra\b/i, group: 'pharma' },
  { word: 'tadalafil', re: /\btadalafil\b/i, group: 'pharma' },
  { word: 'sildenafil', re: /\bsildenafil\b/i, group: 'pharma' },
  { word: 'buy pills online', re: /\bbuy (cheap )?(pills|meds|tramadol|xanax|oxycodone)\b/i, group: 'pharma' },
  { word: 'online casino', re: /\bonline casinos?\b/i, group: 'casino' },
  { word: 'slot gacor', re: /\bslot ?gacor\b|\bjudi (online|slot)\b|\bsitus slot\b/i, group: 'casino' },
  { word: 'casino', re: /\bcasinos?\b/i, group: 'casino' },
  { word: 'poker online', re: /\bpoker online\b|\bonline poker\b/i, group: 'casino' },
  { word: 'betting', re: /\bsports? betting\b|\bbetting sites?\b/i, group: 'casino' },
  { word: 'porn', re: /\bporn(o|hub)?\b|\bxxx videos?\b/i, group: 'adult' },
  { word: 'escort', re: /\bescort (service|girls)\b/i, group: 'adult' },
  { word: 'payday loan', re: /\bpayday loans?\b/i, group: 'loan' },
  { word: 'replica watches', re: /\breplica (watches|rolex|handbags)\b/i, group: 'fake' },
];

/** Japanese keyword-hack vocabulary (fake brand goods). */
const JAPANESE_HACK = /(スーパーコピー|ブランドコピー|激安|偽物|通販|n級|コピー品|最安値|送料無料)/g;

export interface SpamFinding {
  keywords: string[];
  hiddenLinks: { href: string; text: string; why: string }[];
  hiddenSpam: string[]; // keywords seen inside hidden elements
  japaneseHack: boolean;
}

const HIDDEN_STYLE = /(display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(px)?\s*(;|$)|left\s*:\s*-\d{3,}px|top\s*:\s*-\d{3,}px|text-indent\s*:\s*-\d{3,}|height\s*:\s*0(px)?\s*;\s*overflow\s*:\s*hidden|opacity\s*:\s*0(\.0+)?\s*(;|$))/i;

function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ');
}

export function scanSpam(html: string, host: string): SpamFinding {
  const $ = cheerio.load(html);
  const text = visibleText(html);
  const keywords = SPAM_KEYWORDS.filter((k) => k.re.test(text)).map((k) => k.word);
  const hiddenLinks: SpamFinding['hiddenLinks'] = [];
  const hiddenSpam = new Set<string>();
  const bare = host.replace(/^www\./, '').split(':')[0];

  $('[style]').each((_, el) => {
    const style = $(el).attr('style') ?? '';
    if (!HIDDEN_STYLE.test(style)) return;
    const inner = $(el).text();
    for (const k of SPAM_KEYWORDS) if (k.re.test(inner)) hiddenSpam.add(k.word);
    const links = $(el).is('a') ? $(el) : $(el).find('a[href]');
    links.each((__, a) => {
      const href = $(a).attr('href') ?? '';
      if (!/^https?:\/\//i.test(href)) return;
      let h = '';
      try { h = new URL(href).hostname.replace(/^www\./, ''); } catch { return; }
      if (h === bare || h.endsWith('.' + bare)) return;
      hiddenLinks.push({ href, text: $(a).text().trim().slice(0, 80), why: (HIDDEN_STYLE.exec(style)?.[0] ?? 'hidden').trim() });
    });
  });

  const lang = ($('html').attr('lang') ?? '').toLowerCase();
  const jpHits = new Set(text.match(JAPANESE_HACK) ?? []);
  const japaneseHack = !lang.startsWith('ja') && jpHits.size >= 2;

  return { keywords, hiddenLinks: hiddenLinks.slice(0, 20), hiddenSpam: [...hiddenSpam], japaneseHack };
}

/** A strong signal = fail; anything weaker goes to a person. */
export function isStrongSpam(f: SpamFinding): boolean {
  if (f.japaneseHack || f.hiddenSpam.length) return true;
  const strongWords = f.keywords.filter((w) => w !== 'casino' && w !== 'betting');
  return strongWords.length >= 3;
}
