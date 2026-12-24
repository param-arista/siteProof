/**
 * Forms checks: FORM-01..10. FORM-01..08 read the crawled pages' HTML
 * (lib/forms-rules.ts); FORM-09 / FORM-10 open contact forms in a browser
 * with every outgoing non-GET request and every navigation blocked
 * (lib/forms-validate.ts), so nothing is ever sent to the site.
 */
import { blocked, clip, fail, info, manual, na, pass, plural, warn } from '../core/result.js';
import type { CheckModule, CheckResult, Evidence, ScanContext } from '../core/types.js';
import { isScriptSubmitted,
  FORM_TYPE_LABELS, collectsPersonalData, dedupeForms, destinationOf, extractForms, fieldName,
  inputTypeProblems, isEmailField, isValidationCandidate, requiredProblems, unlabeledFields, visibleFields,
  type ParsedForm,
} from './lib/forms-rules.js';
import { testFormValidation, type ValidationOutcome } from './lib/forms-validate.js';

type Form = ParsedForm & { pages: string[] };

const MAX_BROWSER_FORMS = 5;
const PER_FORM_MS = 40_000;
const IDS = ['FORM-01', 'FORM-02', 'FORM-03', 'FORM-04', 'FORM-05', 'FORM-06', 'FORM-07', 'FORM-08', 'FORM-09', 'FORM-10'];

const pathOf = (url: string) => { try { const u = new URL(url); return u.pathname + u.search; } catch { return url; } };
const where = (f: Form) => `${FORM_TYPE_LABELS[f.type].toLowerCase()} form on ${pathOf(f.pageUrl)}${f.pages.length > 1 ? ` (+${f.pages.length - 1} more pages)` : ''}`;
const sel = (f: Form) => f.selector || undefined;

function inventory(forms: Form[]): CheckResult[] {
  if (!forms.length) {
    return [info('FORM-01', 'No forms were found on the pages checked.', undefined, { forms: [] }), info('FORM-02', 'No forms, so no form tool to report.')];
  }
  const counts = new Map<string, number>();
  for (const f of forms) counts.set(FORM_TYPE_LABELS[f.type], (counts.get(FORM_TYPE_LABELS[f.type]) ?? 0) + 1);
  const summary = [...counts].map(([t, n]) => `${n} ${t.toLowerCase()}`).join(', ');
  const ev: Evidence[] = forms.map((f) => ({
    url: f.pageUrl,
    detail: `${FORM_TYPE_LABELS[f.type]} — ${f.builder}${f.fields.length ? `, ${plural(visibleFields(f).length, 'field')}` : ''}${f.pages.length > 1 ? `, on ${plural(f.pages.length, 'page')}` : ''}`,
    selector: sel(f),
    snippet: clip(f.snippet, 200),
  }));
  const data = {
    forms: forms.map((f) => ({
      page: f.pageUrl, pages: f.pages, type: f.type, builder: f.builder, action: f.action, method: f.method,
      formLike: f.formLike, fields: visibleFields(f).map((x) => ({ type: x.type, name: x.name, label: x.label, required: x.required })),
    })),
  };
  const builders = [...new Set(forms.map((f) => f.builder))];
  return [
    info('FORM-01', `${plural(forms.length, 'form')} found: ${summary}.`, ev, data),
    info('FORM-02', `Form tools used: ${builders.join(', ')}.`, forms.map((f) => ({ url: f.pageUrl, detail: `${FORM_TYPE_LABELS[f.type]}: ${f.builder}`, selector: sel(f) })), { builders }),
  ];
}

function form03(forms: Form[], origin: string): CheckResult {
  const relevant = forms.filter((f) => f.type !== 'search' && !f.formLike || f.type === 'embedded');
  if (!relevant.length) return na('FORM-03', 'No forms that send data were found.');
  const rows = relevant.map((f) => ({ f, d: destinationOf(f, origin) }));
  const insecure = rows.filter((r) => !r.d.https);
  const third = [...new Set(rows.filter((r) => r.d.thirdParty).map((r) => r.d.host))];
  const ev: Evidence[] = rows.map((r) => ({
    url: r.f.pageUrl,
    detail: `${FORM_TYPE_LABELS[r.f.type]} sends to ${r.d.host || 'this page'}${r.d.thirdParty ? ' (third party)' : ' (this site)'}${r.d.https ? '' : ' — NOT secure (http)'}`,
    selector: sel(r.f),
    snippet: r.f.action,
  }));
  const data = { destinations: rows.map((r) => ({ page: r.f.pageUrl, type: r.f.type, action: r.f.action, ...r.d })), thirdParties: third };
  if (insecure.length) return fail('FORM-03', `${plural(insecure.length, 'form')} ${insecure.length === 1 ? 'sends' : 'send'} data without a secure connection (http instead of https).`, [...ev.filter((e) => /NOT secure/.test(e.detail)), ...ev.filter((e) => !/NOT secure/.test(e.detail))], data);
  return pass('FORM-03', `All forms send data securely${third.length ? `; ${plural(third.length, 'third-party service')} receive${third.length === 1 ? 's' : ''} form data (${third.join(', ')})` : ' to this site'}.`, ev, data);
}

function form04(forms: Form[]): CheckResult {
  const own = forms.filter((f) => f.type !== 'embedded' && f.fields.length);
  if (!own.length) return na('FORM-04', 'No forms with fields we could inspect.');
  const ev: Evidence[] = [];
  let count = 0;
  for (const f of own) {
    const bad = unlabeledFields(f);
    count += bad.length;
    for (const x of bad) ev.push({ url: f.pageUrl, detail: `${where(f)}: "${fieldName(x)}" field has ${x.placeholder ? 'only placeholder text, no label' : 'no label'}`, selector: x.id ? `#${x.id}` : x.name ? `[name="${x.name}"]` : sel(f) });
  }
  if (count) return fail('FORM-04', `${plural(count, 'form field')} ${count === 1 ? 'has' : 'have'} no label (screen readers can't tell what to type).`, ev, { unlabeled: count });
  return pass('FORM-04', `Every field in ${plural(own.length, 'form')} has a label.`);
}

const FOCUS_TYPES = new Set(['contact', 'newsletter', 'registration', 'comment', 'other', 'checkout']);

function form05(forms: Form[]): CheckResult {
  const own = forms.filter((f) => FOCUS_TYPES.has(f.type) && f.fields.length);
  if (!own.length) return na('FORM-05', 'No contact, signup or similar forms to check.');
  const ev: Evidence[] = [];
  let problems = 0;
  for (const f of own) {
    const { notVisible, noAttribute } = requiredProblems(f);
    for (const x of notVisible) ev.push({ url: f.pageUrl, detail: `${where(f)}: "${fieldName(x)}" is required but not marked (no * or "required")`, selector: sel(f) });
    for (const x of noAttribute) ev.push({ url: f.pageUrl, detail: `${where(f)}: "${fieldName(x)}" shows * but isn't marked required in the code (required / aria-required)`, selector: sel(f) });
    problems += notVisible.length + noAttribute.length;
    if (f.type === 'contact' && !visibleFields(f).some((x) => x.required || x.visiblyRequired)) {
      ev.push({ url: f.pageUrl, detail: `${where(f)}: no field is marked required at all`, selector: sel(f) });
      problems++;
    }
  }
  if (problems) return fail('FORM-05', `${plural(problems, 'required-field problem')} found in the forms.`, ev, { problems });
  return pass('FORM-05', 'Required fields are marked both visibly and in the code.');
}

function form06(forms: Form[]): CheckResult {
  const own = forms.filter((f) => f.type !== 'embedded' && f.type !== 'search' && f.fields.length);
  const ev: Evidence[] = [];
  let wrong = 0;
  let noAuto = 0;
  for (const f of own) {
    const p = inputTypeProblems(f);
    wrong += p.wrongType.length;
    noAuto += p.noAutocomplete.length;
    for (const w of p.wrongType) ev.push({ url: f.pageUrl, detail: `${where(f)}: "${fieldName(w.field)}" is type="${w.field.type}", should be type="${w.expected}"`, selector: sel(f) });
    for (const x of p.noAutocomplete) ev.push({ url: f.pageUrl, detail: `${where(f)}: "${fieldName(x)}" has no autocomplete attribute`, selector: sel(f) });
  }
  const relevant = own.filter((f) => visibleFields(f).some((x) => isEmailField(x) || x.type === 'tel' || /phone|mobile|name/i.test(x.name + x.label)));
  if (!relevant.length) return na('FORM-06', 'No email, phone or name fields to check.');
  const data = { wrongType: wrong, missingAutocomplete: noAuto };
  if (wrong) return fail('FORM-06', `${plural(wrong, 'field')} ${wrong === 1 ? 'uses' : 'use'} the wrong type, so phones show the wrong keyboard${noAuto ? `; ${noAuto} also miss autofill hints` : ''}.`, ev, data);
  if (noAuto) return warn('FORM-06', `${plural(noAuto, 'field')} ${noAuto === 1 ? "doesn't" : "don't"} offer autofill (no autocomplete attribute).`, ev, data);
  return pass('FORM-06', 'Email and phone fields use the right types and offer autofill.');
}

const PUBLIC_TYPES = new Set(['contact', 'newsletter', 'registration', 'comment']);

function form07(forms: Form[], ctx: ScanContext): CheckResult {
  const pub = forms.filter((f) => PUBLIC_TYPES.has(f.type) || (f.type === 'other' && collectsPersonalData(f)));
  if (!pub.length) return na('FORM-07', 'No public forms (contact, signup, comments) to protect.');
  const shopify = ctx.detection.platform === 'shopify';
  const ev: Evidence[] = [];
  const unprotected: Form[] = [];
  const scripted: Form[] = [];
  // the same header / footer form on every page counts once
  const seen = new Set<string>();
  for (const f of pub) {
    const key = `${f.id || f.selector}|${f.type}|${f.builder}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const platform = shopify && /Shopify/.test(f.builder);
    const how = f.hasCaptcha ?? (f.hasHoneypot ? 'honeypot' : platform ? "Shopify's built-in bot protection (hCaptcha when needed)" : null);
    if (how) { ev.push({ url: f.pageUrl, detail: `${where(f)}: protected by ${how}`, selector: sel(f) }); continue; }
    if (isScriptSubmitted(f)) {
      scripted.push(f);
      ev.push({ url: f.pageUrl, detail: `${where(f)}: sent by a script, not by the page — check the service behind it has bot protection`, selector: sel(f) });
      continue;
    }
    unprotected.push(f);
    ev.push({ url: f.pageUrl, detail: `${where(f)}: no captcha or honeypot found`, selector: sel(f) });
  }
  const data = { forms: pub.map((f) => ({ page: f.pageUrl, type: f.type, captcha: f.hasCaptcha, honeypot: f.hasHoneypot, scriptSubmitted: isScriptSubmitted(f) })) };
  if (!unprotected.length && scripted.length) {
    return { ...manual('FORM-07', `${plural(scripted.length, 'form')} ${scripted.length === 1 ? 'is' : 'are'} sent by a script (e.g. an SMS or email sign-up service); check that service blocks bots. The other forms are protected.`, ev), data };
  }
  if (unprotected.length) return fail('FORM-07', `${plural(unprotected.length, 'public form')} ${unprotected.length === 1 ? 'has' : 'have'} no spam protection (captcha or honeypot).`, [...ev.filter((e) => /no captcha/.test(e.detail)), ...ev.filter((e) => !/no captcha/.test(e.detail))], data);
  return pass('FORM-07', `All ${plural(pub.length, 'public form')} have spam protection.`, ev, data);
}

function form08(forms: Form[]): CheckResult {
  const personal = forms.filter(collectsPersonalData);
  if (!personal.length) return na('FORM-08', 'No forms collect personal data.');
  const ev: Evidence[] = personal.map((f) => ({
    url: f.pageUrl,
    detail: `${where(f)}: ${f.consent.checkbox ? 'consent checkbox found' : f.consent.notice ? 'privacy notice / link found, no checkbox' : 'no consent checkbox or privacy notice found'}`,
    selector: sel(f),
    snippet: f.consent.text ? clip(f.consent.text, 160) : undefined,
  }));
  const missing = personal.filter((f) => !f.consent.checkbox && !f.consent.notice).length;
  return {
    ...manual('FORM-08', missing
      ? `${plural(missing, 'form')} collecting personal data ${missing === 1 ? 'shows' : 'show'} no consent or privacy notice — please check whether one is needed.`
      : `Forms collecting personal data show a consent checkbox or privacy notice — please confirm the wording.`, ev),
    data: { forms: personal.map((f) => ({ page: f.pageUrl, type: f.type, ...f.consent })) },
  };
}

async function browserTests(forms: Form[], ctx: ScanContext): Promise<CheckResult[]> {
  const candidates = forms.filter(isValidationCandidate);
  if (!candidates.length) {
    const why = forms.length ? 'There is no contact or enquiry form to test (login, signup, newsletter and checkout forms are never tested).' : 'No forms were found.';
    return [na('FORM-09', why), na('FORM-10', why)];
  }
  const tested: { f: Form; o: ValidationOutcome }[] = [];
  for (const [i, f] of candidates.slice(0, MAX_BROWSER_FORMS).entries()) {
    ctx.log(`Forms: validation test ${i + 1} on ${f.pageUrl}`);
    let t: NodeJS.Timeout | undefined;
    const timer = new Promise<ValidationOutcome>((resolve) => { t = setTimeout(() => resolve({ status: 'page_failed', blocked: [], error: 'timed out' }), PER_FORM_MS); });
    const o = await Promise.race([testFormValidation(ctx.browser, ctx.artifacts, f.pageUrl, f, `form-${i + 1}-validation.jpg`), timer]);
    clearTimeout(t);
    tested.push({ f, o });
  }
  const ran = tested.filter((t) => t.o.verdict);
  const data = {
    tested: tested.map(({ f, o }) => ({
      page: f.pageUrl, status: o.status, error: o.error, verdict: o.verdict, a11y: o.a11y,
      empty: o.empty, bad: o.bad,
      blockedRequests: o.blocked, wouldHaveSubmitted: o.blocked.some((b) => b.submission),
    })),
    skipped: candidates.length - tested.length,
  };
  if (!ran.length) {
    const ev = tested.map(({ f, o }) => ({ url: f.pageUrl, detail: `${where(f)}: ${o.status === 'form_not_found' ? 'form not found when the page was reopened' : `page didn't load (${o.error ?? 'error'})`}` }));
    return [{ ...blocked('FORM-09', "The contact form couldn't be opened for testing.", ev), data }, blocked('FORM-10', "The contact form couldn't be opened for testing.", ev)];
  }

  // FORM-09
  const ev9: Evidence[] = ran.map(({ f, o }) => ({
    url: f.pageUrl,
    detail: `${where(f)}: ${o.verdict!.reason}${o.blocked.some((b) => b.submission) ? ' — SiteProof blocked the outgoing request, nothing was sent' : ''}`,
    selector: sel(f),
    screenshot: o.screenshot,
    snippet: o.empty?.newErrorTexts.length ? clip(o.empty.newErrorTexts.join(' | '), 200) : o.empty?.invalidNative.length ? clip(o.empty.invalidNative.map((x) => `${x.field}: ${x.message}`).join(' | '), 200) : undefined,
  }));
  const worst9 = ran.some((t) => t.o.verdict!.status === 'fail') ? 'fail' : ran.some((t) => t.o.verdict!.status === 'warn') ? 'warn' : 'pass';
  const first = ran.find((t) => t.o.verdict!.status === worst9)!;
  const r9: CheckResult = worst9 === 'pass'
    ? pass('FORM-09', ran.length === 1 ? 'The contact form catches mistakes before sending.' : `All ${ran.length} contact forms catch mistakes before sending.`, ev9, data)
    : (worst9 === 'fail' ? fail : warn)('FORM-09', `The ${where(first.f)} ${first.o.verdict!.reason}.`, ev9, data);

  // FORM-10
  const judged = ran.filter((t) => t.o.a11y && t.o.a11y.status !== 'na');
  let r10: CheckResult;
  if (!judged.length) {
    r10 = na('FORM-10', 'No error messages appeared, so there was nothing to check for screen readers.');
  } else {
    const ev10: Evidence[] = judged.map(({ f, o }) => ({
      url: f.pageUrl,
      detail: `${where(f)}: ${o.a11y!.problems.length ? o.a11y!.problems.join('; ') : o.a11y!.native ? "uses the browser's own messages, which screen readers announce" : 'errors are marked, linked and focused'}`,
      selector: sel(f),
      screenshot: o.screenshot,
    }));
    const worst = judged.some((t) => t.o.a11y!.status === 'fail') ? 'fail' : judged.some((t) => t.o.a11y!.status === 'warn') ? 'warn' : 'pass';
    const w = judged.find((t) => t.o.a11y!.status === worst)!;
    r10 = worst === 'pass'
      ? pass('FORM-10', 'Form error messages reach screen readers and focus moves to the first error.', ev10)
      : worst === 'fail'
        ? fail('FORM-10', 'Form error messages are only visual; screen reader users are not told what went wrong.', ev10, { problems: w.o.a11y!.problems })
        : warn('FORM-10', `Form error messages are partly accessible: ${w.o.a11y!.problems[0]}.`, ev10, { problems: w.o.a11y!.problems });
  }
  return [r9, r10];
}

export const formsModule: CheckModule = {
  name: 'Forms',
  covers: IDS,
  heavy: true,
  timeoutMs: 180_000,
  async run(ctx) {
    const raw: ParsedForm[] = [];
    for (const p of ctx.pages) {
      if (!p.html) continue;
      raw.push(...extractForms(p.html, p.finalUrl || p.url));
    }
    const forms = dedupeForms(raw);
    const out = inventory(forms);
    if (!forms.length) {
      for (const id of IDS.slice(2)) out.push(na(id, 'No forms were found on the pages checked.'));
      return out;
    }
    out.push(form03(forms, ctx.origin), form04(forms), form05(forms), form06(forms), form07(forms, ctx), form08(forms));
    out.push(...(await browserTests(forms, ctx)));
    return out;
  },
};
