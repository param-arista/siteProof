import { describe, expect, it } from 'vitest';
import {
  copyrightYear, currentYears, dedupeLinks, externalVerdict, extractLinks, failedAssets, failedXhr,
  findLegalLinks, findPlaceholders, footerText, groupConsoleErrors, internalVerdict, legalKinds, visibleText,
} from '../src/checks/lib/content-rules.js';
import {
  classifyForm, dedupeForms, destinationOf, detectBuilder, detectCaptcha, extractForms, inputTypeProblems,
  isValidationCandidate, requiredProblems, unlabeledFields, type FormField,
} from '../src/checks/lib/forms-rules.js';
import { judgeAccessibility, judgeValidation, type PhaseResult } from '../src/checks/lib/forms-judge.js';
import type { PageSnapshot } from '../src/core/types.js';

const origin = 'https://shop.test';

function snap(partial: Partial<PageSnapshot>): PageSnapshot {
  return {
    url: `${origin}/`, finalUrl: `${origin}/`, kind: 'home', status: 200, headers: {}, html: '', title: '',
    consoleErrors: [], requests: [], loadMs: 100, ...partial,
  };
}

describe('links', () => {
  const html = `<a href="/about#team">About</a><a href="https://other.test/x">X</a><a href="mailto:a@b.c">m</a>
    <a href="#top">top</a><a href="/account/logout">Log out</a><a href="/cart/add?id=1">Add</a><a href="tel:123">t</a>`;
  it('splits internal and external, skips mailto/hash/unsafe', () => {
    const l = extractLinks(html, `${origin}/`, origin);
    expect(l.internal.map((x) => x.url)).toEqual([`${origin}/about`]);
    expect(l.external.map((x) => x.url)).toEqual(['https://other.test/x']);
  });
  it('dedupes and keeps pages', () => {
    const d = dedupeLinks([
      { url: 'a', text: '', foundOn: 'p1' }, { url: 'a', text: '', foundOn: 'p2' }, { url: 'b', text: '', foundOn: 'p1' },
    ], 1);
    expect(d).toHaveLength(1);
    expect(d[0].pages).toEqual(['p1', 'p2']);
  });
  it('verdicts', () => {
    expect(internalVerdict(200)).toBe('ok');
    expect(internalVerdict(404)).toBe('broken');
    expect(internalVerdict(500)).toBe('broken');
    expect(internalVerdict(401)).toBe('blocked');
    expect(externalVerdict(403)).toBe('blocked');
    expect(externalVerdict(429)).toBe('blocked');
    expect(externalVerdict(999)).toBe('blocked');
    expect(externalVerdict(404)).toBe('broken');
    expect(externalVerdict(0, 'ENOTFOUND')).toBe('broken');
    expect(externalVerdict(0, 'TimeoutError')).toBe('blocked');
  });
});

describe('requests and console', () => {
  const pages = [snap({
    requests: [
      { url: `${origin}/a.png`, method: 'GET', resourceType: 'image', status: 404 },
      { url: `${origin}/b.css`, method: 'GET', resourceType: 'stylesheet', status: 200 },
      { url: `${origin}/c.js`, method: 'GET', resourceType: 'script', failure: 'net::ERR_ABORTED' },
      { url: `${origin}/d.woff2`, method: 'GET', resourceType: 'font', failure: 'net::ERR_CONNECTION_RESET' },
      { url: `${origin}/api/x`, method: 'POST', resourceType: 'fetch', status: 500 },
      { url: `${origin}/api/y`, method: 'GET', resourceType: 'xhr', status: 200 },
    ],
    consoleErrors: [
      { text: 'Uncaught: foo is not defined' }, { text: 'Uncaught: foo is not defined' },
      { text: 'Failed to load resource: the server responded with a status of 404' },
      { text: 'Widget error 12', location: 'https://cdn.other.test/w.js' },
    ],
  })];
  it('finds failed assets, ignoring aborted', () => {
    expect(failedAssets(pages).map((f) => f.url)).toEqual([`${origin}/a.png`, `${origin}/d.woff2`]);
  });
  it('finds failed xhr', () => {
    expect(failedXhr(pages).map((f) => f.url)).toEqual([`${origin}/api/x`]);
  });
  it('groups console errors and skips resource errors', () => {
    const g = groupConsoleErrors(pages, origin);
    expect(g.resourceErrors).toBe(1);
    expect(g.groups[0]).toMatchObject({ count: 2, uncaught: true });
    expect(g.groups[1]).toMatchObject({ firstParty: false });
  });
});

describe('placeholders', () => {
  it('finds lorem ipsum and demo email in visible text only', () => {
    const hits = findPlaceholders('<body><p>Lorem ipsum dolor</p><p>mail test@example.com</p><script>var a="hello world!"</script></body>');
    expect(hits.map((h) => h.label)).toEqual(['Lorem ipsum', 'Demo email address']);
  });
  it('finds builder defaults and placeholder images', () => {
    const hits = findPlaceholders(`<body><h2>I'm a paragraph. Click here</h2><img src="https://via.placeholder.com/300"><p>Just another WordPress site</p></body>`);
    expect(hits.map((h) => h.label).sort()).toEqual(['"I\'m a paragraph" (Wix)', '"Just another WordPress site"', 'Demo / placeholder image'].sort());
  });
  it('is clean on normal text', () => {
    expect(findPlaceholders('<body><p>Welcome to our shop. Hello there!</p></body>')).toEqual([]);
  });
  it('drops hidden text', () => {
    expect(visibleText('<body><p hidden>lorem ipsum</p><p style="display:none">x</p><p>ok</p></body>')).toBe('ok');
  });
});

describe('copyright year', () => {
  it('reads the latest year near ©', () => {
    expect(copyrightYear('© 2020–2026 Acme')?.year).toBe(2026);
    expect(copyrightYear('Copyright 2019 Acme. Founded 1990')?.year).toBe(2019);
    expect(copyrightYear('Acme &copy; 2024')?.year).toBe(2024);
    expect(copyrightYear('No year here')).toBeNull();
  });
  it('uses the footer', () => {
    expect(footerText('<body><p>© 2010 old</p><footer>© 2026 Acme</footer></body>')).toBe('© 2026 Acme');
    expect(footerText('<body><div class="site-footer">(c) 2022</div></body>')).toBe('(c) 2022');
  });
  it('accepts UTC and IST years at New Year', () => {
    expect(currentYears(new Date('2026-12-31T20:00:00Z'))).toEqual([2026, 2027]);
    expect(currentYears(new Date('2026-06-01T00:00:00Z'))).toEqual([2026]);
  });
});

describe('legal pages', () => {
  it('classifies links', () => {
    expect(legalKinds('Shipping & Returns', 'https://s.test/pages/shipping')).toEqual(['refund', 'shipping']);
    expect(legalKinds('', 'https://s.test/policies/privacy-policy')).toEqual(['privacy']);
    expect(legalKinds('Terms of Service', 'https://s.test/policies/terms-of-service')).toEqual(['terms']);
  });
  it('finds the first link per kind', () => {
    const l = findLegalLinks([{ url: 'https://s.test/contact', text: 'Contact', foundOn: 'x' }, { url: 'https://s.test/privacy', text: 'Privacy', foundOn: 'x' }]);
    expect(l.contact?.url).toBe('https://s.test/contact');
    expect(l.privacy?.url).toBe('https://s.test/privacy');
    expect(l.terms).toBeUndefined();
  });
});

const f = (p: Partial<FormField>): FormField => ({
  tag: 'input', type: 'text', name: '', id: '', label: '', labelSource: 'none', placeholder: '', required: false,
  visiblyRequired: false, autocomplete: '', hiddenTrap: false, ...p,
});

describe('form classification', () => {
  const base = { action: '', attrs: '', submitText: '', text: '' };
  it('login vs registration vs reset', () => {
    expect(classifyForm({ ...base, fields: [f({ name: 'log' }), f({ type: 'password', name: 'pwd' })] })).toBe('login');
    expect(classifyForm({ ...base, fields: [f({ type: 'email', name: 'email' }), f({ type: 'password' }), f({ type: 'password', name: 'confirm' })] })).toBe('registration');
    expect(classifyForm({ ...base, action: '/wp-login.php?action=lostpassword', fields: [f({ name: 'user_login' })] })).toBe('password_reset');
  });
  it('search, newsletter, contact, comment, checkout', () => {
    expect(classifyForm({ ...base, fields: [f({ type: 'search', name: 'q' })] })).toBe('search');
    expect(classifyForm({ ...base, attrs: 'role=search', fields: [f({ name: 's' })] })).toBe('search');
    expect(classifyForm({ ...base, submitText: 'Subscribe', fields: [f({ type: 'email', name: 'EMAIL' })] })).toBe('newsletter');
    expect(classifyForm({ ...base, fields: [f({ name: 'your-name' }), f({ type: 'email', name: 'your-email' }), f({ tag: 'textarea', type: 'textarea', name: 'message' })] })).toBe('contact');
    expect(classifyForm({ ...base, action: 'https://x.test/wp-comments-post.php', fields: [f({ tag: 'textarea', type: 'textarea', name: 'comment' }), f({ name: 'author' }), f({ type: 'email', name: 'email' })] })).toBe('comment');
    expect(classifyForm({ ...base, action: '/checkout', fields: [f({ name: 'cc-number' })] })).toBe('checkout');
  });
});

describe('form builders and captcha', () => {
  it('detects builders', () => {
    expect(detectBuilder({ action: '', attrs: 'wpcf7-form', html: '' })).toBe('Contact Form 7');
    expect(detectBuilder({ action: '', attrs: 'name=form_type form_type=contact', html: '<input type="hidden" name="form_type" value="contact">' })).toBe('Shopify contact form');
    expect(detectBuilder({ action: 'https://m.test/contact/index/post/', attrs: '', html: '' })).toBe('Magento contact form');
    expect(detectBuilder({ action: '', attrs: 'webform-submission-contact-form', html: '' })).toBe('Drupal Webform');
    expect(detectBuilder({ action: '', attrs: 'gform_wrapper', html: '' })).toBe('Gravity Forms');
    expect(detectBuilder({ action: '/send', attrs: '', html: '<form>' })).toBe('Custom / not recognised');
  });
  it('detects captchas', () => {
    expect(detectCaptcha('<div class="g-recaptcha">', '')).toBe('reCAPTCHA');
    expect(detectCaptcha('<div class="cf-turnstile">', '')).toBe('Turnstile');
    expect(detectCaptcha('<form>', '<script src="https://www.google.com/recaptcha/api.js?render=abc">')).toBe('reCAPTCHA');
    expect(detectCaptcha('<form>', '<p>none</p>')).toBeNull();
  });
});

describe('extractForms + static checks', () => {
  const page = `${origin}/contact`;
  const html = `<body>
    <form id="c" method="post" action="http://shop.test/send">
      <input name="your-name" placeholder="Name">
      <label for="e">Email *</label><input id="e" name="email" type="text">
      <label for="p">Phone</label><input id="p" name="phone" required>
      <textarea name="message" aria-label="Message"></textarea>
      <div style="position:absolute;left:-5000px"><input name="b_hp" tabindex="-1"></div>
      <button>Send</button>
    </form>
    <form role="search" action="/search"><input type="search" name="q" aria-label="Search"></form>
    <iframe src="https://docs.google.com/forms/d/e/abc/viewform"></iframe>
  </body>`;
  const forms = extractForms(html, page);
  const contact = forms.find((x) => x.type === 'contact')!;
  it('finds forms, a search, an embed and the honeypot', () => {
    expect(forms.map((x) => x.type)).toEqual(['contact', 'search', 'embedded']);
    expect(contact.hasHoneypot).toBe(true);
    expect(forms[2].builder).toBe('Google Forms');
    expect(isValidationCandidate(contact)).toBe(true);
    expect(isValidationCandidate(forms[1])).toBe(false);
  });
  it('FORM-03 insecure action', () => {
    expect(destinationOf(contact, origin)).toMatchObject({ https: false, thirdParty: false });
    expect(destinationOf({ ...contact, action: 'https://forms.hsforms.com/x' }, origin)).toMatchObject({ https: true, thirdParty: true });
  });
  it('FORM-04 placeholder-only field', () => {
    expect(unlabeledFields(contact).map((x) => x.name)).toEqual(['your-name']);
  });
  it('FORM-05 required marking', () => {
    const r = requiredProblems(contact);
    expect(r.notVisible.map((x) => x.name)).toEqual(['phone']);
    expect(r.noAttribute.map((x) => x.name)).toEqual(['email']);
  });
  it('FORM-06 types and autocomplete', () => {
    const r = inputTypeProblems(contact);
    expect(r.wrongType.map((x) => `${x.field.name}:${x.expected}`)).toEqual(['email:email', 'phone:tel']);
    expect(r.noAutocomplete.map((x) => x.name)).toEqual(['your-name', 'email', 'phone']);
  });
  it('dedupes the same form across pages', () => {
    const nl = '<form action="/subscribe" method="post"><label for="n">Email</label><input id="n" type="email" name="email"><button>Subscribe</button></form>';
    const d = dedupeForms([...extractForms(nl, `${origin}/a`), ...extractForms(nl, `${origin}/b`)]);
    expect(d).toHaveLength(1);
    expect(d[0].pages).toHaveLength(2);
  });
  it('finds form-like groups outside <form>', () => {
    const g = extractForms('<body><div class="contact-form"><label for="a">Email</label><input id="a" type="email" name="email"><textarea name="msg" aria-label="Message"></textarea><button>Send</button></div></body>', page);
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ formLike: true, type: 'contact' });
  });
});

const phase = (p: Partial<PhaseResult>): PhaseResult => ({
  invalidNative: [], ariaInvalid: [], describedByLinked: 0, focusInForm: false, focusOnInvalid: false, focused: '',
  hasEmail: false, hasPhone: false, newErrorTexts: [], newLiveTexts: [], submissionAttempted: false, blockedCount: 0, ...p,
});

describe('FORM-09 / FORM-10 verdicts', () => {
  it('fails when an empty form tries to send', () => {
    expect(judgeValidation(phase({ submissionAttempted: true })).status).toBe('fail');
  });
  it('passes native validation with email rejected', () => {
    const empty = phase({ invalidNative: [{ field: 'email', message: 'Fill out this field' }], focusOnInvalid: true });
    const bad = phase({ hasEmail: true, emailRejected: true, invalidNative: [{ field: 'email', message: 'x' }] });
    expect(judgeValidation(empty, bad).status).toBe('pass');
    expect(judgeAccessibility(empty)).toMatchObject({ status: 'pass', native: true });
  });
  it('fails when a bad email is sent', () => {
    const empty = phase({ newErrorTexts: ['Please fill in'] });
    expect(judgeValidation(empty, phase({ hasEmail: true, submissionAttempted: true })).status).toBe('fail');
  });
  it('warns on short phone and no errors', () => {
    expect(judgeValidation(phase({})).status).toBe('warn');
    expect(judgeValidation(phase({ ariaInvalid: ['a'] }), phase({ hasEmail: true, emailRejected: true, hasPhone: true })).status).toBe('warn');
  });
  it('FORM-10 custom errors', () => {
    expect(judgeAccessibility(phase({ newErrorTexts: ['Required'] })).status).toBe('fail');
    expect(judgeAccessibility(phase({ ariaInvalid: ['a'], describedByLinked: 1 })).status).toBe('warn');
    expect(judgeAccessibility(phase({ ariaInvalid: ['a'], describedByLinked: 1, focusOnInvalid: true, focusInForm: true })).status).toBe('pass');
    expect(judgeAccessibility(phase({})).status).toBe('na');
  });
});

describe('bot challenges', () => {
  it('ignores Vercel / Cloudflare challenge requests', () => {
    const p = [snap({ requests: [{ url: `${origin}/.well-known/vercel/security/request-challenge`, method: 'GET', resourceType: 'fetch', status: 708 }] })];
    expect(failedXhr(p)).toEqual([]);
  });
});

describe('detectBuilder ignores visible text', () => {
  it('does not call a form WooCommerce because an option says so', async () => {
    const { detectBuilder } = await import('../src/checks/lib/forms-rules.js');
    expect(detectBuilder({ action: '', attrs: 'role="search"', html: '<select><option>WooCommerce</option></select>' })).toBe('Custom / not recognised');
    expect(detectBuilder({ action: '', attrs: '', html: '<div class="woocommerce-product-search"><input></div>' })).toBe('WooCommerce');
  });
});

describe('classifyForm: sign-up boxes', () => {
  it('a phone box with a dial-code picker is a sign-up, not a contact form', async () => {
    const { classifyForm } = await import('../src/checks/lib/forms-rules.js');
    const base = { id: '', label: 'Phone', labelSource: 'label' as const, placeholder: '', required: false, visiblyRequired: false, autocomplete: 'tel-national', hiddenTrap: false };
    const fields = [
      { ...base, tag: 'select', type: 'select', name: 'country', label: 'Country code' },
      { ...base, tag: 'input', type: 'tel', name: 'phone' },
    ];
    expect(classifyForm({ action: 'https://x.test/#', attrs: 'id="WndrSms"', fields, submitText: 'Sign up', text: 'Get texts contact[phone]' })).toBe('newsletter');
  });
});
