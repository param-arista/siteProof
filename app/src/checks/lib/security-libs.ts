/**
 * SEC-15: detect common JS libraries + versions and compare against a small
 * built-in table of known-vulnerable ranges (a subset of the retire.js data,
 * with CVE IDs). Pure — no network.
 */

export interface VulnRange {
  /** Affected when atOrAbove <= version < below. */
  atOrAbove?: string;
  below: string;
  cves: string[];
  summary: string;
}

export interface LibraryRule {
  id: string; // key used in detection
  name: string; // shown to people
  /** Matches a script URL; group 1 = version when it's in the URL. */
  urlPatterns: RegExp[];
  /** Matches a banner / global in source text; group 1 = version. */
  textPatterns: RegExp[];
  vulns: VulnRange[];
  /** Whole major lines that are end-of-life (warn even without a CVE match). */
  eol?: { below: string; atOrAbove?: string; note: string }[];
}

const V = '(\\d+\\.\\d+(?:\\.\\d+)?)';

export const LIBRARIES: LibraryRule[] = [
  {
    id: 'jquery', name: 'jQuery',
    urlPatterns: [
      new RegExp(`jquery[-.]${V}(?:\\.slim)?(?:\\.min)?\\.js`, 'i'),
      new RegExp(`/jquery/${V}/`, 'i'),
      new RegExp(`jquery@${V}`, 'i'),
      new RegExp(`/jquery(?:\\.min)?\\.js\\?ver=${V}`, 'i'),
    ],
    textPatterns: [new RegExp(`jQuery (?:JavaScript Library )?v${V}`, 'i'), new RegExp(`jquery:\\s*["']${V}["']`)],
    vulns: [
      { below: '1.9.0', cves: ['CVE-2012-6708'], summary: 'XSS through selector strings' },
      { below: '3.0.0', atOrAbove: '1.4.0', cves: ['CVE-2015-9251'], summary: 'XSS via cross-domain ajax responses' },
      { below: '3.4.0', cves: ['CVE-2019-11358'], summary: 'Prototype pollution in jQuery.extend' },
      { below: '3.5.0', atOrAbove: '1.2.0', cves: ['CVE-2020-11022', 'CVE-2020-11023'], summary: 'XSS when passing HTML to DOM methods' },
    ],
  },
  {
    id: 'jquery-ui', name: 'jQuery UI',
    urlPatterns: [
      new RegExp(`jquery-ui[-.]${V}(?:\\.custom)?(?:\\.min)?\\.js`, 'i'),
      new RegExp(`/jqueryui/${V}/`, 'i'),
      new RegExp(`jquery-ui@${V}`, 'i'),
      new RegExp(`/jquery-ui(?:\\.min)?\\.js\\?ver=${V}`, 'i'),
    ],
    textPatterns: [new RegExp(`jQuery UI - v${V}`, 'i')],
    vulns: [
      { below: '1.13.0', cves: ['CVE-2021-41182', 'CVE-2021-41183', 'CVE-2021-41184'], summary: 'XSS in datepicker / position options' },
      { below: '1.13.2', cves: ['CVE-2022-31160'], summary: 'XSS in checkboxradio labels' },
    ],
  },
  {
    id: 'bootstrap', name: 'Bootstrap',
    urlPatterns: [
      new RegExp(`bootstrap[-.]${V}(?:\\.bundle)?(?:\\.min)?\\.js`, 'i'),
      new RegExp(`/bootstrap/${V}/`, 'i'),
      new RegExp(`bootstrap@${V}`, 'i'),
      new RegExp(`/bootstrap(?:\\.bundle)?(?:\\.min)?\\.js\\?ver=${V}`, 'i'),
    ],
    textPatterns: [new RegExp(`Bootstrap v${V}`, 'i')],
    vulns: [
      { below: '3.4.0', cves: ['CVE-2018-14040', 'CVE-2018-14041', 'CVE-2018-14042'], summary: 'XSS in data-* attributes' },
      { below: '3.4.1', cves: ['CVE-2019-8331'], summary: 'XSS in tooltip / popover data-template' },
      { atOrAbove: '4.0.0', below: '4.3.1', cves: ['CVE-2019-8331'], summary: 'XSS in tooltip / popover data-template' },
      { atOrAbove: '2.0.0', below: '4.0.0', cves: ['CVE-2024-6484'], summary: 'XSS in carousel (no fix in 3.x)' },
      { atOrAbove: '4.0.0', below: '5.0.0', cves: ['CVE-2024-6531'], summary: 'XSS in carousel (no fix in 4.x)' },
    ],
  },
  {
    id: 'lodash', name: 'Lodash',
    urlPatterns: [new RegExp(`lodash[-.]${V}(?:\\.min)?\\.js`, 'i'), new RegExp(`/lodash\\.js/${V}/`, 'i'), new RegExp(`lodash@${V}`, 'i')],
    textPatterns: [new RegExp(`lodash(?:\\.com)?[^\\n]{0,40}?(?:v|version\\s*=?\\s*['"]?)${V}`, 'i'), new RegExp(`VERSION\\s*=\\s*['"]${V}['"][^\\n]{0,80}lodash`, 'i')],
    vulns: [
      { below: '4.17.12', cves: ['CVE-2019-10744'], summary: 'Prototype pollution in defaultsDeep' },
      { below: '4.17.19', cves: ['CVE-2020-8203'], summary: 'Prototype pollution in zipObjectDeep' },
      { below: '4.17.21', cves: ['CVE-2021-23337'], summary: 'Command injection in template' },
    ],
  },
  {
    id: 'moment', name: 'Moment.js',
    urlPatterns: [new RegExp(`moment[-.]${V}(?:\\.min)?\\.js`, 'i'), new RegExp(`/moment\\.js/${V}/`, 'i'), new RegExp(`moment@${V}`, 'i'), new RegExp(`/moment(?:\\.min)?\\.js\\?ver=${V}`, 'i')],
    textPatterns: [new RegExp(`//! moment\\.js\\s*(?:\\n//! )?version : ${V}`, 'i'), new RegExp(`moment\\.js[^\\n]{0,20}version\\s*:\\s*${V}`, 'i')],
    vulns: [
      { below: '2.29.2', cves: ['CVE-2022-24785'], summary: 'Path traversal in locale loading' },
      { atOrAbove: '2.18.0', below: '2.29.4', cves: ['CVE-2022-31129'], summary: 'ReDoS in RFC 2822 parsing' },
    ],
  },
  {
    id: 'angularjs', name: 'AngularJS (1.x)',
    urlPatterns: [new RegExp(`angular[-.]${V}(?:\\.min)?\\.js`, 'i'), new RegExp(`/angularjs/${V}/`, 'i'), new RegExp(`angular@${V}`, 'i')],
    textPatterns: [new RegExp(`AngularJS v${V}`, 'i')],
    vulns: [
      { below: '1.8.0', cves: ['CVE-2020-7676'], summary: 'XSS via <option> in <select>' },
      { atOrAbove: '1.3.0', below: '2.0.0', cves: ['CVE-2024-21490'], summary: 'ReDoS in ng-srcset (no fix: AngularJS is end-of-life)' },
    ],
    eol: [{ below: '2.0.0', note: 'AngularJS reached end of life in January 2022' }],
  },
  {
    id: 'vue', name: 'Vue',
    urlPatterns: [new RegExp(`vue[-.]${V}(?:\\.min)?\\.js`, 'i'), new RegExp(`/vue/${V}/`, 'i'), new RegExp(`vue@${V}`, 'i')],
    textPatterns: [new RegExp(`Vue\\.js v${V}`, 'i')],
    vulns: [{ atOrAbove: '2.0.0', below: '3.0.0', cves: ['CVE-2024-9506'], summary: 'ReDoS in parseHTML (no fix: Vue 2 is end-of-life)' }],
    eol: [{ atOrAbove: '2.0.0', below: '3.0.0', note: 'Vue 2 reached end of life on 31 December 2023' }],
  },
  {
    id: 'handlebars', name: 'Handlebars',
    urlPatterns: [new RegExp(`handlebars[-.]${V}(?:\\.min)?\\.js`, 'i'), new RegExp(`/handlebars\\.js/${V}/`, 'i'), new RegExp(`handlebars@${V}`, 'i')],
    textPatterns: [new RegExp(`handlebars v${V}`, 'i')],
    vulns: [
      { below: '4.6.0', cves: ['CVE-2019-20920'], summary: 'Arbitrary code execution via crafted templates' },
      { below: '4.7.7', cves: ['CVE-2021-23369', 'CVE-2021-23383'], summary: 'Remote code execution when compiling untrusted templates' },
    ],
  },
  {
    id: 'underscore', name: 'Underscore',
    urlPatterns: [new RegExp(`underscore[-.]${V}(?:\\.min)?\\.js`, 'i'), new RegExp(`/underscore\\.js/${V}/`, 'i'), new RegExp(`underscore@${V}`, 'i'), new RegExp(`/underscore(?:\\.min)?\\.js\\?ver=${V}`, 'i')],
    textPatterns: [new RegExp(`Underscore\\.js ${V}`, 'i')],
    vulns: [{ atOrAbove: '1.3.2', below: '1.12.1', cves: ['CVE-2021-23358'], summary: 'Arbitrary code execution in template' }],
  },
  {
    id: 'dompurify', name: 'DOMPurify',
    urlPatterns: [new RegExp(`purify[-.]${V}(?:\\.min)?\\.js`, 'i'), new RegExp(`/dompurify/${V}/`, 'i'), new RegExp(`dompurify@${V}`, 'i')],
    textPatterns: [new RegExp(`DOMPurify ${V}`, 'i')],
    vulns: [
      { below: '2.5.4', cves: ['CVE-2024-45801'], summary: 'Sanitiser bypass via nesting depth' },
      { atOrAbove: '3.0.0', below: '3.1.3', cves: ['CVE-2024-45801'], summary: 'Sanitiser bypass via nesting depth' },
    ],
  },
  {
    id: 'knockout', name: 'Knockout',
    urlPatterns: [new RegExp(`knockout[-.]${V}(?:\\.min)?\\.js`, 'i'), new RegExp(`/knockout/${V}/`, 'i'), new RegExp(`knockout@${V}`, 'i')],
    textPatterns: [new RegExp(`Knockout JavaScript library v${V}`, 'i')],
    vulns: [{ below: '3.5.0', cves: ['CVE-2019-14862'], summary: 'XSS via afterRender' }],
  },
];

/** Compares dotted versions: -1, 0, 1. Missing parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

export function inRange(version: string, r: { atOrAbove?: string; below: string }): boolean {
  if (r.atOrAbove && compareVersions(version, r.atOrAbove) < 0) return false;
  return compareVersions(version, r.below) < 0;
}

export interface DetectedLibrary { id: string; name: string; version: string; source: string }

/** Library + version from a script URL, if the URL names one. */
export function libraryFromUrl(url: string): DetectedLibrary | null {
  for (const lib of LIBRARIES) {
    for (const p of lib.urlPatterns) {
      const m = p.exec(url);
      if (m) return { id: lib.id, name: lib.name, version: m[1], source: url };
    }
  }
  return null;
}

/** Libraries + versions found in source text (banners, inline bundles). */
export function librariesFromText(text: string, source: string): DetectedLibrary[] {
  const out: DetectedLibrary[] = [];
  for (const lib of LIBRARIES) {
    for (const p of lib.textPatterns) {
      const m = p.exec(text);
      if (m) { out.push({ id: lib.id, name: lib.name, version: m[1], source }); break; }
    }
  }
  return out;
}

/** Library id whose name appears in a script URL with no version (worth reading the file's banner). */
export function unversionedLibraryHint(url: string): string | null {
  const file = url.split(/[?#]/)[0].split('/').pop() ?? '';
  for (const lib of LIBRARIES) {
    const key = lib.id === 'angularjs' ? 'angular' : lib.id === 'dompurify' ? 'purify' : lib.id;
    if (new RegExp(`(^|[^a-z])${key.replace('-', '[-.]?')}([^a-z]|$)`, 'i').test(file) && /\.js$/i.test(file)) return lib.id;
  }
  return null;
}

export interface LibraryFinding extends DetectedLibrary { cves: string[]; summaries: string[]; eol?: string }

export function assessLibrary(d: DetectedLibrary): LibraryFinding {
  const lib = LIBRARIES.find((l) => l.id === d.id);
  const cves = new Set<string>();
  const summaries: string[] = [];
  for (const v of lib?.vulns ?? []) {
    if (inRange(d.version, v)) { v.cves.forEach((c) => cves.add(c)); summaries.push(v.summary); }
  }
  const eol = lib?.eol?.find((e) => inRange(d.version, e))?.note;
  return { ...d, cves: [...cves], summaries, eol };
}

/** Keeps one entry per library + version. */
export function dedupeLibraries(list: DetectedLibrary[]): DetectedLibrary[] {
  const seen = new Map<string, DetectedLibrary>();
  for (const d of list) {
    const k = `${d.id}@${d.version}`;
    if (!seen.has(k)) seen.set(k, d);
  }
  return [...seen.values()];
}
