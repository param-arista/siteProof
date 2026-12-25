/**
 * FORM-09 / FORM-10 browser test: opens a contact form, submits it empty and
 * with wrong values, and records what the visitor would see.
 *
 * SAFETY: before the page loads, every request that isn't a GET is aborted,
 * and after the first load every navigation (a GET form submission, a
 * redirect to a thank-you page) and every websocket is aborted too. Service
 * workers are blocked (context option + register() stub) so nothing can slip past
 * the router; websockets to private / internal hosts are never connected.
 * Nothing typed here can reach the site.
 */
import type { Page, Locator, Route } from 'playwright';
import type { BrowserHandle, Artifacts } from '../../core/types.js';
import { currentSignal } from '../../core/browser.js';
import { isBlockedBrowserUrl } from '../../core/ssrf.js';
import { judgeAccessibility, judgeValidation, type PhaseResult } from './forms-judge.js';

export interface BlockedRequest { phase: string; method: string; url: string; navigation: boolean; submission: boolean }

export interface ValidationOutcome {
  status: 'ok' | 'page_failed' | 'form_not_found';
  empty?: PhaseResult;
  bad?: PhaseResult;
  blocked: BlockedRequest[];
  screenshot?: string;
  error?: string;
  verdict?: ReturnType<typeof judgeValidation>;
  a11y?: ReturnType<typeof judgeAccessibility>;
}

/** Hosts whose blocked calls are noise (analytics, captcha), not a form submission. */
const NOISE = /google-analytics|googletagmanager|doubleclick|facebook|hotjar|clarity\.ms|recaptcha|hcaptcha|challenges\.cloudflare|sentry|segment|mixpanel|analytics|stats|pixel|beacon|newrelic|nr-data/i;

const INIT_SCRIPT = `(() => {
  // tsx / esbuild may wrap functions passed to evaluate() in __name(); make it a no-op.
  window.__name = window.__name || ((f) => f);
  try { if (navigator.serviceWorker) navigator.serviceWorker.register = () => Promise.reject(new Error('blocked by SiteProof')); } catch (e) {}
  window.__spInvalid = [];
  document.addEventListener('invalid', (e) => {
    const t = e.target; if (t && t.setAttribute) { t.setAttribute('data-sp-invalid', '1'); window.__spInvalid.push(t.name || t.id || t.type); }
  }, true);
})();`;

/** Visible, short texts that look like error messages, inside or right around the form. */
function errorTextsFn(form: Element): { errors: string[]; live: string[] } {
  const RE = /required|invalid|please|error|must|valid|empty|missing|incorrect|enter |fill|pflicht|ungültig|obligatoire/i;
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  };
  const scope = form.parentElement?.parentElement ?? form;
  const errors = new Set<string>();
  for (const el of Array.from(scope.querySelectorAll('*'))) {
    if (['SCRIPT', 'STYLE', 'OPTION', 'SELECT', 'TEXTAREA', 'INPUT', 'BUTTON'].includes(el.tagName)) continue;
    const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent ?? '').join(' ').replace(/\s+/g, ' ').trim();
    if (!own || own.length > 200 || !RE.test(own) || !visible(el)) continue;
    errors.add(own);
  }
  const live = new Set<string>();
  for (const el of Array.from(document.querySelectorAll('[role="alert"], [aria-live="assertive"], [aria-live="polite"], [role="status"]'))) {
    const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (t && visible(el)) live.add(t.slice(0, 200));
  }
  return { errors: [...errors], live: [...live] };
}

function fieldStateFn(form: Element) {
  const fields = Array.from(form.querySelectorAll('input, select, textarea')).filter((el) => {
    const t = (el.getAttribute('type') ?? 'text').toLowerCase();
    return !['hidden', 'submit', 'button', 'reset', 'image'].includes(t);
  }) as (HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)[];
  const name = (el: Element) => el.getAttribute('name') || el.id || el.getAttribute('type') || el.tagName.toLowerCase();
  const invalidEvents = fields.filter((el) => el.getAttribute('data-sp-invalid') === '1');
  const ariaInvalid = fields.filter((el) => el.getAttribute('aria-invalid') === 'true');
  const describedByLinked = [...new Set([...invalidEvents, ...ariaInvalid])].filter((el) => {
    const ids = `${el.getAttribute('aria-describedby') ?? ''} ${el.getAttribute('aria-errormessage') ?? ''}`.trim().split(/\s+/).filter(Boolean);
    return ids.some((id) => (document.getElementById(id)?.textContent ?? '').trim().length > 0);
  });
  const active = document.activeElement;
  const marked = (el: Element | null, role: string) => !!el && el.getAttribute('data-sp-role') === role;
  const roleRejected = (role: string) => {
    const el = form.querySelector(`[data-sp-role="${role}"]`);
    if (!el) return undefined;
    if (el.getAttribute('data-sp-invalid') === '1' || el.getAttribute('aria-invalid') === 'true') return true;
    const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    return ids.some((id) => /valid|correct|format|mail|phone|number|digits/i.test(document.getElementById(id)?.textContent ?? ''));
  };
  return {
    invalidNative: invalidEvents.map((el) => ({ field: name(el), message: (el as HTMLInputElement).validationMessage ?? '' })),
    ariaInvalid: ariaInvalid.map(name),
    describedByLinked: describedByLinked.length,
    focusInForm: !!active && form.contains(active),
    focusOnInvalid: !!active && form.contains(active) && (active.getAttribute('data-sp-invalid') === '1' || active.getAttribute('aria-invalid') === 'true'),
    focused: active ? `${active.tagName.toLowerCase()}${active.getAttribute('name') ? `[name=${active.getAttribute('name')}]` : ''}` : '',
    emailRejected: roleRejected('email'),
    phoneRejected: roleRejected('phone'),
    hasEmail: marked(form.querySelector('[data-sp-role="email"]'), 'email'),
    hasPhone: marked(form.querySelector('[data-sp-role="phone"]'), 'phone'),
  };
}

/** Fill wrong values: bad email, 2-digit phone, harmless text elsewhere. Marks the email / phone fields. */
function fillBadFn(form: Element) {
  const fields = Array.from(form.querySelectorAll('input, textarea')) as (HTMLInputElement | HTMLTextAreaElement)[];
  const out: { index: number; role: string; value: string }[] = [];
  fields.forEach((el, index) => {
    const type = (el.getAttribute('type') ?? (el.tagName === 'TEXTAREA' ? 'textarea' : 'text')).toLowerCase();
    if (['hidden', 'submit', 'button', 'reset', 'image', 'checkbox', 'radio', 'file', 'password', 'date', 'range', 'color'].includes(type)) return;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return; // honeypot / hidden
    const words = `${el.name} ${el.id} ${el.placeholder} ${el.getAttribute('aria-label') ?? ''} ${el.labels?.[0]?.textContent ?? ''}`.toLowerCase();
    let role = 'text';
    let value = 'SiteProof QA';
    if (type === 'email' || /e-?mail/.test(words)) { role = 'email'; value = 'not-an-email'; }
    else if (type === 'tel' || /phone|\btel\b|mobile|whatsapp/.test(words)) { role = 'phone'; value = '12'; }
    else if (type === 'number') { role = 'number'; value = '1'; }
    else if (type === 'url') { role = 'url'; value = 'https://example.com'; }
    else if (el.tagName === 'TEXTAREA') { role = 'message'; value = 'SiteProof QA test - please ignore'; }
    el.setAttribute('data-sp-role', role);
    out.push({ index, role, value });
  });
  return out;
}

async function submit(page: Page, form: Locator): Promise<string> {
  const btn = form.locator('button[type="submit"], input[type="submit"], button:not([type])').first();
  if (await btn.count()) {
    try {
      await btn.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
      await btn.click({ timeout: 4000 });
      return 'clicked';
    } catch { /* covered by a banner: fall through */ }
  }
  // requestSubmit() runs the browser's validation exactly like a click.
  await form.evaluate((f) => {
    const el = f as HTMLFormElement;
    if (typeof el.requestSubmit === 'function') el.requestSubmit(); else el.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  }).catch(() => {});
  return 'requestSubmit';
}

async function phase(page: Page, form: Locator, before: { errors: string[]; live: string[] }, blocked: BlockedRequest[], name: string, roles: string[] = []): Promise<PhaseResult> {
  await page.waitForTimeout(1500);
  const mine = blocked.filter((b) => b.phase === name);
  const gone = page.url().startsWith('chrome-error') || !(await form.count().catch(() => 0));
  const after = gone ? { errors: [], live: [] } : await form.evaluate(errorTextsFn, undefined, { timeout: 5000 }).catch(() => ({ errors: [], live: [] }));
  const state = gone ? null : await form.evaluate(fieldStateFn, undefined, { timeout: 5000 }).catch(() => null);
  return {
    ...(state ?? {
      invalidNative: [], ariaInvalid: [], describedByLinked: 0, focusInForm: false, focusOnInvalid: false, focused: '',
      hasEmail: roles.includes('email'), hasPhone: roles.includes('phone'),
    }),
    newErrorTexts: after.errors.filter((t) => !before.errors.includes(t)).slice(0, 10),
    newLiveTexts: after.live.filter((t) => !before.live.includes(t)).slice(0, 5),
    submissionAttempted: mine.some((b) => b.submission),
    blockedCount: mine.length,
  };
}

export async function testFormValidation(
  browser: BrowserHandle,
  artifacts: Artifacts,
  pageUrl: string,
  form: { index: number; id: string; action: string },
  shotName: string,
): Promise<ValidationOutcome> {
  const blocked: BlockedRequest[] = [];
  // the forms check ran out of time: don't open another tab
  if (currentSignal()?.aborted) return { status: 'page_failed', blocked, error: 'Stopped: the check ran out of time' };
  const { page, context } = await browser.newPage();
  const wsCache = new Map<string, Promise<boolean>>();
  let loaded = false;
  let phaseName = 'load';
  const pageHost = new URL(pageUrl).host;
  let actionHost = pageHost;
  try { actionHost = new URL(form.action).host; } catch { /* keep */ }
  const out: ValidationOutcome = { status: 'ok', blocked };
  try {
    await context.addInitScript(INIT_SCRIPT);
    await context.route('**/*', (route: Route) => {
      const r = route.request();
      const nav = r.isNavigationRequest();
      let host = '';
      try { host = new URL(r.url()).host; } catch { /* data: etc. */ }
      const ours = host === pageHost || host === actionHost;
      const containsInput = /not-an-email|SiteProof/i.test(decodeURIComponent(r.url()));
      if (r.method() !== 'GET' || (loaded && nav) || (loaded && containsInput)) {
        blocked.push({
          phase: phaseName, method: r.method(), url: r.url().slice(0, 300), navigation: nav,
          submission: loaded && (nav || containsInput || (ours && !NOISE.test(r.url()))),
        });
        // A 204 answer to a navigation keeps the browser on the form (an abort would show an
        // error page); it is answered here, so the request still never reaches the site.
        return nav ? route.fulfill({ status: 204, body: '' }) : route.abort('blockedbyclient');
      }
      return route.fallback();
    });
    // replaces the handle's websocket guard on this context, so it repeats the private-host check
    await context.routeWebSocket(/.*/, async (ws) => {
      if (loaded) { blocked.push({ phase: phaseName, method: 'WEBSOCKET', url: ws.url().slice(0, 300), navigation: false, submission: false }); await ws.close().catch(() => {}); return; }
      if (await isBlockedBrowserUrl(ws.url(), wsCache).catch(() => true)) { await ws.close({ code: 1008, reason: 'blocked by SiteProof' }).catch(() => {}); return; }
      ws.connectToServer();
    });

    const load = async () => {
      loaded = false;
      const res = await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForLoadState('load', { timeout: 12_000 }).catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      loaded = true;
      return res;
    };
    const res = await load().catch((e: Error) => { out.error = e.message.split('\n')[0]; return null; });
    if (!res || res.status() >= 400) { out.status = 'page_failed'; out.error ??= `HTTP ${res?.status()}`; return out; }

    const locate = () => (form.id ? page.locator(`form[id="${form.id}"]`).first() : page.locator('form').nth(form.index));
    let f = locate();
    if (!(await f.count())) { out.status = 'form_not_found'; return out; }

    // Phase 1: submit empty.
    phaseName = 'empty';
    let before = await f.evaluate(errorTextsFn, undefined, { timeout: 5000 });
    await submit(page, f);
    out.empty = await phase(page, f, before, blocked, 'empty');
    try {
      const shot = await f.screenshot({ type: 'jpeg', quality: 70, timeout: 5000 });
      out.screenshot = await artifacts.save(shotName, shot);
    } catch { /* form off-screen / detached */ }

    // Phase 2: fresh page, wrong values.
    phaseName = 'reload';
    await load();
    f = locate();
    if (await f.count()) {
      phaseName = 'bad';
      const plan = await f.evaluate(fillBadFn, undefined, { timeout: 5000 });
      const inputs = f.locator('input, textarea');
      for (const p of plan) {
        await inputs.nth(p.index).fill(p.value, { timeout: 2000 }).catch(() => {});
      }
      before = await f.evaluate(errorTextsFn, undefined, { timeout: 5000 });
      await submit(page, f);
      out.bad = await phase(page, f, before, blocked, 'bad', plan.map((p) => p.role));
    }
    out.verdict = judgeValidation(out.empty, out.bad);
    out.a11y = judgeAccessibility(out.empty);
    return out;
  } catch (e) {
    out.error = (e as Error).message.split('\n')[0];
    if (!out.empty) out.status = 'page_failed';
    else { out.verdict = judgeValidation(out.empty, out.bad); out.a11y = judgeAccessibility(out.empty); }
    return out;
  } finally {
    await context.close().catch(() => {});
  }
}
