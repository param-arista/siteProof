/**
 * Linear-time scanning of untrusted page text (HTML, inline JS / CSS, XML,
 * headers). Scanned sites are hostile: a regex such as
 * `/<nav\b[\s\S]*?<\/nav>/g` or `/<a\b[^>]*>/g` restarts at every unclosed
 * opener and scans to the end of the input, so a 2 MB page of `<nav ` costs
 * ~10^11 steps of synchronous work and freezes the whole server. These
 * helpers give the same results as those regexes on every input, but each
 * character is visited a bounded number of times.
 */

/** Backstop for regex passes over page text. Bigger than every fetch cap, so normal pages are never cut. */
export const MAX_SCAN_CHARS = 5_000_000;

/** The first `max` characters of `s` (a backstop against huge rendered pages). */
export function capHtml(s: string, max = MAX_SCAN_CHARS): string {
  return s.length > max ? s.slice(0, max) : s;
}

const sticky = (re: RegExp) => new RegExp(re.source, re.flags.replace(/[gy]/g, '') + 'y');
const global = (re: RegExp) => new RegExp(re.source, re.flags.replace(/[gy]/g, '') + 'g');

const LT = 60; // <
const GT = 62; // >

/** ASCII lower-case of a char code (what the regex `i` flag does for ASCII patterns). */
const lc = (c: number) => (c >= 65 && c <= 90 ? c + 32 : c);
const isWordCode = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;

/**
 * Index of the next "<" at or after `from`, or -1. A plain loop: V8's indexOf
 * and regex search cost ~100 ns a character on degenerate text like 2 MB of "<".
 */
function nextLt(s: string, from: number): number {
  for (let i = from, n = s.length; i < n; i++) if (s.charCodeAt(i) === LT) return i;
  return -1;
}

/** Does `s` hold the lower-case ASCII `word` at `i`, case-insensitively? */
function hasAt(s: string, i: number, word: string): boolean {
  if (i + word.length > s.length) return false;
  for (let j = 0; j < word.length; j++) if (lc(s.charCodeAt(i + j)) !== word.charCodeAt(j)) return false;
  return true;
}

/**
 * The first of `names` (lower-case ASCII, in alternation order) written at
 * `i` (case-insensitive), followed by a non-word character when `boundary`.
 */
function nameAt(s: string, i: number, names: string[], boundary: boolean): string | undefined {
  const c = lc(s.charCodeAt(i));
  for (let k = 0; k < names.length; k++) {
    const n = names[k];
    if (n.length && n.charCodeAt(0) !== c) continue;
    if (hasAt(s, i, n) && !(boundary && isWordCode(s.charCodeAt(i + n.length)))) return n;
  }
  return undefined;
}

/** Index of the lower-case ASCII `needle` at or after `from`, case-insensitively, or -1. */
export function indexOfCI(s: string, needle: string, from: number): number {
  const first = needle.charCodeAt(0);
  for (let i = from, end = s.length - needle.length; i <= end; i++) {
    if (lc(s.charCodeAt(i)) === first && hasAt(s, i, needle)) return i;
  }
  return -1;
}

/**
 * Same as `s.replace(/<!--[\s\S]*?-->/g, repl)`.
 * Once a comment has no end, no later one can have one either.
 */
export function removeComments(s: string, repl = ' '): string {
  const out: string[] = [];
  let pos = 0;
  for (let i = nextLt(s, 0); i !== -1; i = nextLt(s, i + 1)) {
    if (!s.startsWith('!--', i + 1)) continue;
    const e = s.indexOf('-->', i + 4);
    if (e === -1) break;
    out.push(s.slice(pos, i), repl);
    pos = e + 3;
    i = e + 2;
  }
  if (!pos) return s;
  out.push(s.slice(pos));
  return out.join('');
}

/** Same as `s.replace(/<[^>]+>/g, repl)`. */
export function stripTags(s: string, repl = ' '): string {
  const out: string[] = [];
  let pos = 0;
  for (let i = nextLt(s, 0); i !== -1; i = nextLt(s, i + 1)) {
    if (i + 1 >= s.length || s.charCodeAt(i + 1) === GT) continue; // [^>]+ needs one character
    const gt = s.indexOf('>', i + 1);
    if (gt === -1) break; // no later "<" can find a ">" either
    out.push(s.slice(pos, i), repl);
    pos = gt + 1;
    i = gt;
  }
  if (!pos) return s;
  out.push(s.slice(pos));
  return out.join('');
}

/** Same as `s.match(/<[a-z][^>]*>/gi) ?? []`. */
export function tagList(s: string): string[] {
  const out: string[] = [];
  for (let i = nextLt(s, 0); i !== -1; i = nextLt(s, i + 1)) {
    const c = lc(s.charCodeAt(i + 1));
    if (c < 97 || c > 122) continue;
    const gt = s.indexOf('>', i + 1);
    if (gt === -1) break;
    out.push(s.slice(i, gt + 1));
    i = gt;
  }
  return out;
}

export interface Block {
  /** Index of the "<". */
  start: number;
  /** The element name as written in the page. */
  name: string;
  /** Index just after the opening tag's ">" (or after the name when no ">" is required). */
  openEnd: number;
  /** Index of the closing "</name>". */
  closeStart: number;
  /** Index just after the closing tag. */
  end: number;
}

/**
 * Elements whose content runs to the first `</name>`, in document order,
 * non-overlapping, case-insensitive — the matches of
 * `/<(a|b)\b[^>]*>[\s\S]*?<\/\1>/gi` (`openTag: true`, the default) or
 * `/<(a|b)\b[\s\S]*?<\/\1>/gi` (`openTag: false`). `boundary: false` drops the `\b`.
 * An element whose closing tag never comes stops that name for the rest of the
 * input (no later one can be closed either), so the scan is linear.
 * Names must be ASCII.
 */
export function elementBlocks(s: string, names: string[], opts: { openTag?: boolean; boundary?: boolean } = {}): Block[] {
  const openTag = opts.openTag ?? true;
  const boundary = opts.boundary ?? true;
  const live = names.map((n) => n.toLowerCase());
  const out: Block[] = [];
  for (let i = nextLt(s, 0); i !== -1 && live.length; i = nextLt(s, i + 1)) {
    // alternation order, like the regex
    const name = nameAt(s, i + 1, live, boundary);
    if (!name) continue;
    const nameEnd = i + 1 + name.length;
    let openEnd = nameEnd;
    if (openTag) {
      const gt = s.indexOf('>', nameEnd);
      if (gt === -1) break; // no later opener can find a ">" either
      openEnd = gt + 1;
    }
    const close = indexOfCI(s, `</${name}>`, openEnd);
    if (close === -1) { live.splice(live.indexOf(name), 1); continue; }
    const end = close + name.length + 3;
    out.push({ start: i, name: s.slice(i + 1, nameEnd), openEnd, closeStart: close, end });
    i = end - 1;
  }
  return out;
}

/** Replaces every block with `fn(block)`. */
export function replaceBlocks(s: string, blocks: Block[], fn: (b: Block) => string): string {
  if (!blocks.length) return s;
  const out: string[] = [];
  let pos = 0;
  for (const b of blocks) {
    out.push(s.slice(pos, b.start), fn(b));
    pos = b.end;
  }
  out.push(s.slice(pos));
  return out.join('');
}

type Finder = (s: string, from: number) => { index: number; length: number } | null;

/**
 * Finds the next match of a prefix regex. Tag openers (`/</g`, `/<meta/gi`,
 * `/<script\b/gi`, `/<(img|video)\b/gi`) get a plain character loop, which is
 * ~50x faster than regex search on degenerate text like 2 MB of "<".
 */
function finder(prefix: RegExp): Finder {
  const tag = /^<(?:\(([a-z|]+)\)|([a-z]*))(\\b)?$/.exec(prefix.source);
  if (tag && (prefix.flags.includes('i') || !(tag[1] ?? tag[2]))) {
    const names = (tag[1] ?? tag[2]).split('|');
    const boundary = !!tag[3];
    return (s, from) => {
      for (let i = nextLt(s, from); i !== -1; i = nextLt(s, i + 1)) {
        const n = nameAt(s, i + 1, names, boundary);
        if (n !== undefined) return { index: i, length: n.length + 1 };
      }
      return null;
    };
  }
  const p = global(prefix);
  return (s, from) => {
    p.lastIndex = from;
    const m = p.exec(s);
    return m ? { index: m.index, length: m[0].length } : null;
  };
}

/**
 * The matches of `re` (as with matchAll) for patterns shaped
 * `PREFIX [^S]* REST` (also `[^S]+` / `[^S]*?`), e.g.
 * `/<script\b[^>]*\bsrc=["']([^"']+)["']/gi` with prefix `/<script\b/gi`.
 *
 * Every opener that shares the same next stop character `S` with an earlier
 * one can only match if that earlier one matches too (its `[^S]*` can reach
 * anything the later one reaches), so after a failed opener the scan jumps
 * past the stop character instead of retrying each nested opener — the
 * regex's own backtracking would do that, quadratically. Results equal the
 * plain regex except for openers nested inside one tag after an earlier
 * match in the same tag. `needsStop`: the pattern can't match without a
 * stop character after the opener (e.g. it ends in `[^>]*>`).
 *
 * `prefix` must be linear on its own and must not contain `S`.
 */
export function matchByGroup(s: string, prefix: RegExp, re: RegExp, opts: { stop?: string; needsStop?: boolean; first?: boolean } = {}): RegExpExecArray[] {
  const stop = opts.stop ?? '>';
  const find = finder(prefix);
  const r = sticky(re);
  const stops = stop.length === 1 ? null : new RegExp(`[${stop.replace(/[\]\\^-]/g, '\\$&')}]`, 'g');
  const nextStop = (from: number) => {
    if (!stops) return s.indexOf(stop, from);
    stops.lastIndex = from;
    return stops.exec(s)?.index ?? -1;
  };
  const out: RegExpExecArray[] = [];
  let lastGt = -2; // stop of the previous opener: reused while openers stay inside the same tag
  for (let m = find(s, 0); m; ) {
    const i = m.index;
    const gt = lastGt >= i + m.length || lastGt === -1 ? lastGt : nextStop(i + m.length);
    lastGt = gt;
    if (gt === -1 && opts.needsStop) break;
    r.lastIndex = i;
    const hit = r.exec(s);
    if (hit) {
      out.push(hit);
      if (opts.first) break;
      m = find(s, Math.max(i + hit[0].length, i + 1));
    } else {
      if (gt === -1) break; // every later opener fails too
      m = find(s, gt + 1);
    }
  }
  return out;
}

/** `re.test(s)` for the patterns described at matchByGroup. */
export function testByGroup(s: string, prefix: RegExp, re: RegExp, opts: { stop?: string; needsStop?: boolean } = {}): boolean {
  return matchByGroup(s, prefix, re, { ...opts, first: true }).length > 0;
}

/**
 * The text of each tag that starts with `prefix` (e.g. `/<meta/gi`), up to and
 * including its first ">" (or to the end of the input for an unclosed last
 * one); openers nested inside a tag are part of that tag. For patterns with
 * two `[^>]` quantifiers, which are quadratic even inside one tag: test each
 * attribute on the tag text instead.
 */
export function tagsStartingWith(s: string, prefix: RegExp): { index: number; text: string }[] {
  const find = finder(prefix);
  const out: { index: number; text: string }[] = [];
  for (let m = find(s, 0); m; ) {
    const gt = s.indexOf('>', m.index + m.length);
    out.push({ index: m.index, text: gt === -1 ? s.slice(m.index) : s.slice(m.index, gt + 1) });
    if (gt === -1) break;
    m = find(s, gt + 1);
  }
  return out;
}
