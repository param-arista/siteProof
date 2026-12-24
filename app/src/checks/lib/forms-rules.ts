/**
 * Pure rules for the forms checks (FORM-01..08): find forms in rendered HTML,
 * classify them, detect the builder, and run the static checks. No browser,
 * no network — unit-tested in test/content-forms.test.ts.
 */
import { load, type CheerioAPI } from 'cheerio';
import type { AnyNode, Element } from 'domhandler';

export type FormType =
  | 'contact' | 'newsletter' | 'search' | 'login' | 'registration' | 'password_reset'
  | 'checkout' | 'comment' | 'unsubscribe' | 'embedded' | 'other';

export const FORM_TYPE_LABELS: Record<FormType, string> = {
  contact: 'Contact / enquiry',
  newsletter: 'Newsletter signup',
  search: 'Search',
  login: 'Login',
  registration: 'Registration',
  password_reset: 'Password reset',
  checkout: 'Checkout / cart',
  comment: 'Comment',
  unsubscribe: 'Unsubscribe',
  embedded: 'Embedded third-party form',
  other: 'Other',
};

export interface FormField {
  tag: string; // input / select / textarea
  type: string; // text, email, tel, checkbox… (select / textarea for those)
  name: string;
  id: string;
  label: string; // accessible name we could find ('' = none)
  labelSource: 'label' | 'aria-label' | 'aria-labelledby' | 'title' | 'none';
  placeholder: string;
  required: boolean; // required / aria-required
  visiblyRequired: boolean; // "*" or "required" in its label
  autocomplete: string;
  hiddenTrap: boolean; // looks like a honeypot
}

export interface ParsedForm {
  pageUrl: string;
  /** Index among <form> elements on the page (-1 for form-like groups and embeds). */
  index: number;
  formLike: boolean;
  selector: string;
  id: string;
  action: string; // absolute
  method: string; // GET / POST
  type: FormType;
  builder: string;
  fields: FormField[];
  submitText: string;
  hasCaptcha: string | null; // "reCAPTCHA" / "hCaptcha" / "Turnstile" / null
  hasHoneypot: boolean;
  consent: { checkbox: boolean; notice: boolean; text: string };
  allRequiredNote: boolean; // "All fields are required" text in the form
  snippet: string;
}

const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image']);

const text = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

function attr($el: ReturnType<CheerioAPI>, n: string): string {
  return text($el.attr(n));
}

function labelFor($: CheerioAPI, el: Element): { label: string; source: FormField['labelSource'] } {
  const $el = $(el);
  const aria = attr($el, 'aria-label');
  if (aria) return { label: aria, source: 'aria-label' };
  const by = attr($el, 'aria-labelledby');
  if (by) {
    const t = by.split(/\s+/).map((id) => text($(`[id="${id.replace(/"/g, '')}"]`).first().text())).join(' ').trim();
    if (t) return { label: t, source: 'aria-labelledby' };
  }
  const id = attr($el, 'id');
  if (id) {
    const l = $(`label[for="${id.replace(/"/g, '')}"]`).first();
    if (l.length && text(l.text())) return { label: text(l.text()), source: 'label' };
  }
  const wrap = $el.closest('label');
  if (wrap.length) {
    const clone = wrap.clone();
    clone.find('input, select, textarea').remove();
    const t = text(clone.text());
    if (t) return { label: t, source: 'label' };
  }
  const title = attr($el, 'title');
  if (title) return { label: title, source: 'title' };
  return { label: '', source: 'none' };
}

function isHoneypot($: CheerioAPI, el: Element): boolean {
  const $el = $(el);
  const n = `${attr($el, 'name')} ${attr($el, 'id')} ${attr($el, 'class')}`;
  if (/honeypot|\bhp\b|ak_hp|_gotcha|bot-?field|wpforms-field-hp|gform_validation_container|nf-field-hp|a_password|leave.*blank/i.test(n)) return true;
  const wrapper = $el.parents().toArray().slice(0, 3).map((p) => `${$(p).attr('class') ?? ''} ${$(p).attr('id') ?? ''} ${$(p).attr('style') ?? ''}`).join(' ');
  if (/gform_validation_container|wpforms-field-hp|honeypot|hp-field/i.test(wrapper)) return true;
  const style = `${attr($el, 'style')} ${wrapper}`;
  const tabIndex = attr($el, 'tabindex');
  return /(left|top)\s*:\s*-\d{3,}/i.test(style) && tabIndex === '-1';
}

function fieldsOf($: CheerioAPI, root: AnyNode[] | ReturnType<CheerioAPI>): FormField[] {
  const out: FormField[] = [];
  $(root as never).find('input, select, textarea').each((_, el) => {
    const $el = $(el);
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? (attr($el, 'type').toLowerCase() || 'text') : tag;
    if (SKIP_TYPES.has(type)) return;
    const { label, source } = labelFor($, el);
    const required = $el.is('[required]') || attr($el, 'aria-required') === 'true';
    const visiblyRequired = /\*|required|pflicht|obligatoire/i.test(label);
    out.push({
      tag, type, name: attr($el, 'name'), id: attr($el, 'id'), label, labelSource: source,
      placeholder: attr($el, 'placeholder'), required, visiblyRequired,
      autocomplete: attr($el, 'autocomplete'), hiddenTrap: isHoneypot($, el),
    });
  });
  return out;
}

/** The words that describe a field (name, id, label, placeholder). */
export function fieldWords(f: Pick<FormField, 'name' | 'id' | 'label' | 'placeholder'>): string {
  return `${f.name} ${f.id} ${f.label} ${f.placeholder}`.toLowerCase();
}

export const isEmailField = (f: FormField) => f.type === 'email' || (['text', ''].includes(f.type) && /e-?mail/.test(fieldWords(f)));
export const isPhoneField = (f: FormField) => f.type === 'tel' || (['text', 'number', ''].includes(f.type) && /phone|\btel\b|mobile|telefon|whatsapp/.test(fieldWords(f)));
const isNameField = (f: FormField) => ['text', ''].includes(f.type) && /(^|\W|_)(first|last|full|your)?[ _-]?name\b|nombre|\bnom\b/.test(fieldWords(f)) && !/user ?name|company|business/.test(fieldWords(f));

/** Classify a form from its fields, action, ids / classes and button text. */
export function classifyForm(info: { action: string; attrs: string; fields: FormField[]; submitText: string; text: string }): FormType {
  const visible = info.fields.filter((f) => !f.hiddenTrap);
  const hay = `${info.action} ${info.attrs} ${info.submitText} ${info.text} ${visible.map(fieldWords).join(' ')}`.toLowerCase();
  const passwords = visible.filter((f) => f.type === 'password').length;
  const has = (re: RegExp) => re.test(hay);
  if (has(/checkout|\/cart\b|cc-?number|card ?number|cvv|cvc|billing_|payment/)) return 'checkout';
  if (has(/forgot|lost ?password|reset ?password|lostpassword|recover/) && passwords === 0) return 'password_reset';
  if (passwords >= 2 || (passwords >= 1 && has(/register|sign ?up|create (an )?account|form_type=create_customer|registration/))) return 'registration';
  if (passwords === 1) return 'login';
  if (has(/unsubscribe|opt-?out/)) return 'unsubscribe';
  if (has(/wp-comments-post|commentform|leave a (reply|comment)|post comment/)) return 'comment';
  const textual = visible.filter((f) => !['checkbox', 'radio'].includes(f.type));
  if (visible.some((f) => f.type === 'search') || (textual.length <= 2 && has(/\bsearch\b|role=search|[?&/]s=|\bname=q\b|(^| )(q|s|query|search)( |$)/) && !visible.some((f) => f.tag === 'textarea'))) {
    if (!visible.some(isEmailField)) return 'search';
  }
  const hasMessage = visible.some((f) => f.tag === 'textarea');
  // one phone or email box and nothing else = a newsletter / SMS sign-up, even if field names say "contact[...]"
  // (a country / dial-code picker beside the box doesn't count)
  const boxes = textual.filter((f) => f.tag !== 'select');
  if (!hasMessage && boxes.length === 1 && (isEmailField(boxes[0]) || isPhoneField(boxes[0]))) return 'newsletter';
  if (!hasMessage && visible.some(isEmailField) && textual.length <= 3 && has(/subscribe|newsletter|sign ?up|list-manage|klaviyo|mailchimp|contact\[tags\]|newsletter\/subscriber|updates|join/)) return 'newsletter';
  if (hasMessage && (visible.some(isEmailField) || visible.some(isPhoneField) || visible.some(isNameField))) return 'contact';
  if (has(/contact|enquir|inquir|get in touch|quote|form_type=contact|wpcf7|message/) && (visible.some(isEmailField) || visible.some(isPhoneField))) return 'contact';
  if (!hasMessage && visible.some(isEmailField) && textual.length === 1) return 'newsletter';
  if (has(/register|sign ?up|create (an )?account/)) return 'registration';
  return 'other';
}

/**
 * The form never posts itself: action "#" / javascript:, onsubmit="return false", or a group of
 * fields with no <form>. A script sends the data (usually to a service such as Klaviyo or
 * Attentive, which run their own bot checks), so the page alone can't show its spam protection. Pure.
 */
export function isScriptSubmitted(f: Pick<ParsedForm, 'action' | 'pageUrl' | 'formLike' | 'snippet'>): boolean {
  if (f.formLike) return true;
  if (/onsubmit\s*=\s*["']\s*return\s+false/i.test(f.snippet)) return true;
  const a = (f.action || '').trim();
  if (!a || /^javascript:/i.test(a)) return true;
  try {
    const u = new URL(a, f.pageUrl), p = new URL(f.pageUrl);
    return u.href.endsWith('#') && u.origin + u.pathname === p.origin + p.pathname;
  } catch { return false; }
}

/** Which form plugin / builder made this form. */
export function detectBuilder(info: { action: string; attrs: string; html: string }): string {
  // markup only: visible text (e.g. a dropdown option saying "WooCommerce") must not name the builder
  const markup = info.html.slice(0, 8000).replace(/>[^<]*</g, '><');
  const a = `${info.attrs} ${markup}`;
  const action = info.action.toLowerCase();
  const rules: [RegExp | ((s: string) => boolean), string][] = [
    [/wpcf7/i, 'Contact Form 7'],
    [/wpforms/i, 'WPForms'],
    [/\bgform|gravityform/i, 'Gravity Forms'],
    [/elementor-form/i, 'Elementor Forms'],
    [/ninja-forms|\bnf-form/i, 'Ninja Forms'],
    [/fluentform|ff-el-/i, 'Fluent Forms'],
    [/formidable|frm_form/i, 'Formidable Forms'],
    [/value="contact"[^>]*name="form_type"|name="form_type"[^>]*value="contact"/i, 'Shopify contact form'],
    [/name="form_type"[^>]*value="customer"|value="customer"[^>]*name="form_type"/i, 'Shopify customer (newsletter) form'],
    [/name="form_type"/i, 'Shopify form'],
    [() => /\/contact\/index\/post/.test(action), 'Magento contact form'],
    [() => /newsletter\/subscriber\/new/.test(action), 'Magento newsletter form'],
    [/webform-submission/i, 'Drupal Webform'],
    [/name="form_id"/i, 'Drupal form'],
    [/wix-?forms?|data-testid="form-container"|wixui-form/i, 'Wix Forms'],
    [/hs-form|hsforms|hbspt/i, 'HubSpot'],
    [() => /forms\.hsforms\.com|hubspot/.test(action), 'HubSpot'],
    [() => /list-manage\.com/.test(action), 'Mailchimp'],
    [/mc4wp|mc-embedded/i, 'Mailchimp'],
    [/klaviyo/i, 'Klaviyo'],
    [() => /docs\.google\.com\/forms/.test(action), 'Google Forms'],
    [() => /formspree\.io/.test(action), 'Formspree'],
    [/data-netlify|netlify-honeypot/i, 'Netlify Forms'],
    [/\bw-form\b|data-wf-page|wf-form/i, 'Webflow form'],
    [/typeform/i, 'Typeform'],
    [/jotform/i, 'Jotform'],
    [/woocommerce/i, 'WooCommerce'],
  ];
  for (const [r, name] of rules) {
    if (typeof r === 'function' ? r(a) : r.test(a)) return name;
  }
  return 'Custom / not recognised';
}

/** Third-party form embeds (iframes / scripts) we can list but not inspect. */
const EMBEDS: [RegExp, string][] = [
  [/docs\.google\.com\/forms|forms\.gle/i, 'Google Forms'],
  [/typeform\.com/i, 'Typeform'],
  [/hsforms\.(net|com)|share\.hsforms|hubspot\.com\/.*forms/i, 'HubSpot'],
  [/jotform\.(com|me)/i, 'Jotform'],
  [/forms\.office\.com|forms\.microsoft\.com/i, 'Microsoft Forms'],
  [/tally\.so/i, 'Tally'],
  [/airtable\.com\/embed/i, 'Airtable form'],
  [/cognitoforms\.com/i, 'Cognito Forms'],
  [/zoho\.(com|in|eu)\/forms|forms\.zohopublic/i, 'Zoho Forms'],
];

export function detectCaptcha(formHtml: string, pageHtml: string): string | null {
  const f = formHtml;
  if (/cf-turnstile|challenges\.cloudflare\.com\/turnstile/i.test(f)) return 'Turnstile';
  if (/h-captcha|hcaptcha/i.test(f)) return 'hCaptcha';
  if (/g-recaptcha|recaptcha/i.test(f)) return 'reCAPTCHA';
  // Invisible / v3 captchas are page-level: a script plus a badge.
  if (/challenges\.cloudflare\.com\/turnstile/i.test(pageHtml)) return 'Turnstile';
  if (/hcaptcha\.com\/1\/api\.js/i.test(pageHtml)) return 'hCaptcha';
  if (/grecaptcha-badge|recaptcha\/(api|enterprise)\.js\?(.*&)?render=|recaptcha\/(api|enterprise)\.js/i.test(pageHtml)) return 'reCAPTCHA';
  return null;
}

const CONSENT_RE = /privacy|consent|agree|terms|gdpr|dsgvo|datenschutz|personal data|data protection/i;

function stringify($: CheerioAPI, el: AnyNode | AnyNode[]): string {
  return $.html(el as never) ?? '';
}

/** All forms (and form-like groups, and embeds) in one page's rendered HTML. */
export function extractForms(html: string, pageUrl: string): ParsedForm[] {
  const $ = load(html);
  const forms: ParsedForm[] = [];
  const pageText = html;

  $('form').each((index, el) => {
    const $f = $(el);
    const fields = fieldsOf($, $f);
    if (!fields.length) return; // e.g. a lone "Add to cart" button form
    let action = pageUrl;
    try { action = new URL(attr($f, 'action') || pageUrl, pageUrl).toString(); } catch { /* keep */ }
    const method = (attr($f, 'method') || 'GET').toUpperCase();
    const attrs = [$f, ...$f.parents().toArray().slice(0, 4).map((p) => $(p))]
      .map((x) => `${x.attr('id') ?? ''} ${x.attr('class') ?? ''} ${x.attr('role') ?? ''} ${x.attr('aria-label') ?? ''}`).join(' ');
    const submitText = text($f.find('button, input[type="submit"]').map((_, b) => $(b).text() || $(b).attr('value') || $(b).attr('aria-label') || '').get().join(' '));
    const hidden = $f.find('input[type="hidden"]').map((_, h) => `name=${$(h).attr('name')} ${$(h).attr('name')}=${$(h).attr('value')}`).get().join(' ');
    const formHtml = stringify($, el);
    const plain = text($f.text());
    const type = classifyForm({ action, attrs: `${attrs} ${hidden}`, fields, submitText, text: plain.slice(0, 600) });
    const id = attr($f, 'id');
    const consentBox = fields.some((f) => f.type === 'checkbox' && CONSENT_RE.test(f.label + ' ' + f.name));
    const notice = CONSENT_RE.test(plain) || $f.find('a[href*="privacy" i]').length > 0;
    forms.push({
      pageUrl, index, formLike: false,
      selector: id ? `form#${id}` : `form >> nth=${index}`,
      id, action, method, type,
      builder: detectBuilder({ action, attrs: `${attrs} ${hidden}`, html: formHtml }),
      fields, submitText,
      hasCaptcha: detectCaptcha(formHtml, pageText),
      hasHoneypot: fields.some((f) => f.hiddenTrap) || /netlify-honeypot|ak_hp|_gotcha/i.test(formHtml),
      consent: { checkbox: consentBox, notice, text: (plain.match(new RegExp(`[^.]{0,80}(${CONSENT_RE.source})[^.]{0,80}`, 'i'))?.[0] ?? '').trim() },
      allRequiredNote: /all fields (are )?(required|mandatory)|required fields are marked/i.test(plain),
      snippet: formHtml.replace(/\s+/g, ' ').slice(0, 300),
    });
  });

  // Form-like groups: fields outside any <form> (JS-driven forms).
  const orphans = $('input, select, textarea').toArray().filter((el) => {
    const $el = $(el);
    if ($el.closest('form').length) return false;
    const t = (attr($el, 'type') || 'text').toLowerCase();
    return !SKIP_TYPES.has(t);
  });
  if (orphans.length) {
    const groups = new Map<AnyNode, Element[]>();
    for (const el of orphans) {
      const $el = $(el);
      const container = $el.closest('[role="form"], [class*="form" i], [id*="form" i]').get(0) ?? $el.closest('main, body').get(0) ?? el;
      const g = groups.get(container) ?? [];
      g.push(el);
      groups.set(container, g);
    }
    for (const [container, els] of groups) {
      const fields = fieldsOf($, $(els).parent());
      const own = fields.filter((f) => els.some((e) => ($(e).attr('name') ?? '') === f.name && ($(e).attr('id') ?? '') === f.id));
      if (!own.length) continue;
      // A lone search box outside a form is common; keep it, it's still a form.
      const $c = $(container);
      const attrs = `${$c.attr('id') ?? ''} ${$c.attr('class') ?? ''} ${$c.attr('role') ?? ''}`;
      const submitText = text($c.find('button').first().text());
      const html = stringify($, container);
      const plain = text($c.text()).slice(0, 600);
      forms.push({
        pageUrl, index: -1, formLike: true, selector: '', id: $c.attr('id') ?? '', action: pageUrl, method: 'JS',
        type: classifyForm({ action: '', attrs, fields: own, submitText, text: plain }),
        builder: detectBuilder({ action: '', attrs, html }), fields: own, submitText,
        hasCaptcha: detectCaptcha(html, pageText), hasHoneypot: own.some((f) => f.hiddenTrap),
        consent: { checkbox: own.some((f) => f.type === 'checkbox' && CONSENT_RE.test(f.label)), notice: CONSENT_RE.test(plain), text: '' },
        allRequiredNote: /all fields (are )?(required|mandatory)/i.test(plain),
        snippet: html.replace(/\s+/g, ' ').slice(0, 300),
      });
    }
  }

  // Embedded third-party forms (iframes, plus HubSpot / Typeform scripts).
  $('iframe[src], [data-tf-widget], [data-tf-live], script[src]').each((_, el) => {
    const $el = $(el);
    const src = $el.attr('src') ?? ($el.attr('data-tf-widget') ? 'typeform.com' : $el.attr('data-tf-live') ? 'typeform.com' : '');
    const tag = el.tagName.toLowerCase();
    for (const [re, name] of EMBEDS) {
      if (!re.test(src)) continue;
      if (tag === 'script' && !/hsforms|typeform|jotform/i.test(src)) continue;
      if (tag === 'script' && forms.some((f) => f.builder === name)) continue; // the script already rendered a <form>
      if (forms.some((f) => f.type === 'embedded' && f.builder === name && f.action === src)) continue;
      forms.push({
        pageUrl, index: -1, formLike: true, selector: tag === 'iframe' ? `iframe[src="${src}"]` : '', id: '', action: src, method: 'EMBED',
        type: 'embedded', builder: name, fields: [], submitText: '', hasCaptcha: null, hasHoneypot: false,
        consent: { checkbox: false, notice: false, text: '' }, allRequiredNote: false, snippet: stringify($, el).slice(0, 300),
      });
    }
  });
  return forms;
}

/** Same form seen on several pages (header newsletter, footer search) → one entry. */
export function formKey(f: ParsedForm): string {
  return `${f.type}|${f.builder}|${f.action.replace(/[?#].*$/, '')}|${f.fields.map((x) => `${x.type}:${x.name}`).join(',')}`;
}

export function dedupeForms(forms: ParsedForm[]): (ParsedForm & { pages: string[] })[] {
  const map = new Map<string, ParsedForm & { pages: string[] }>();
  for (const f of forms) {
    const k = f.type === 'embedded' || f.formLike || f.action !== f.pageUrl ? formKey(f) : `${formKey(f)}|${f.pageUrl}`;
    const e = map.get(k);
    if (e) { if (!e.pages.includes(f.pageUrl)) e.pages.push(f.pageUrl); continue; }
    map.set(k, { ...f, pages: [f.pageUrl] });
  }
  return [...map.values()];
}

/** Forms that collect personal data from the public. */
export function collectsPersonalData(f: ParsedForm): boolean {
  if (['search', 'login', 'embedded', 'checkout', 'password_reset'].includes(f.type)) return false;
  return f.fields.some((x) => !x.hiddenTrap && (isEmailField(x) || isPhoneField(x) || isNameField(x)));
}

export const visibleFields = (f: ParsedForm) => f.fields.filter((x) => !x.hiddenTrap);

/** FORM-03: action must be https; destination host is own site or a third party. */
export function destinationOf(f: ParsedForm, origin: string): { https: boolean; host: string; thirdParty: boolean } {
  try {
    const u = new URL(f.action);
    return { https: u.protocol === 'https:', host: u.host, thirdParty: u.origin !== origin && !u.host.endsWith('.' + new URL(origin).host.replace(/^www\./, '')) && u.host.replace(/^www\./, '') !== new URL(origin).host.replace(/^www\./, '') };
  } catch {
    return { https: false, host: '', thirdParty: false };
  }
}

/** FORM-04: fields whose only name is a placeholder (or nothing). */
export function unlabeledFields(f: ParsedForm): FormField[] {
  return visibleFields(f).filter((x) => x.labelSource === 'none' && !['hidden'].includes(x.type));
}

/** FORM-05: problems with required-field marking. */
export function requiredProblems(f: ParsedForm): { notVisible: FormField[]; noAttribute: FormField[] } {
  const v = visibleFields(f);
  return {
    notVisible: f.allRequiredNote ? [] : v.filter((x) => x.required && !x.visiblyRequired && x.type !== 'checkbox'),
    noAttribute: v.filter((x) => x.visiblyRequired && !x.required),
  };
}

/** FORM-06: wrong input types and missing autocomplete on personal fields. */
export function inputTypeProblems(f: ParsedForm): { wrongType: { field: FormField; expected: string }[]; noAutocomplete: FormField[] } {
  const wrongType: { field: FormField; expected: string }[] = [];
  const noAutocomplete: FormField[] = [];
  for (const x of visibleFields(f)) {
    const email = isEmailField(x);
    const phone = isPhoneField(x);
    if (email && x.type !== 'email') wrongType.push({ field: x, expected: 'email' });
    else if (phone && x.type !== 'tel') wrongType.push({ field: x, expected: 'tel' });
    if ((email || phone || isNameField(x)) && !x.autocomplete) noAutocomplete.push(x);
  }
  return { wrongType, noAutocomplete };
}

/** Short human name for a field in evidence. */
export function fieldName(x: FormField): string {
  return x.label || x.placeholder || x.name || x.id || x.type;
}

/** Forms we may run the FORM-09 validation test on (never login, registration, checkout, newsletter, search…). */
export function isValidationCandidate(f: ParsedForm): boolean {
  return f.type === 'contact' && !f.formLike && f.index >= 0;
}
