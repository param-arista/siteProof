/**
 * Pure verdicts for FORM-09 (validation) and FORM-10 (accessible errors),
 * from what the browser test recorded. Unit-tested.
 */

/** What one submit attempt showed. */
export interface PhaseResult {
  invalidNative: { field: string; message: string }[]; // browser validation fired ("invalid" events)
  ariaInvalid: string[];
  describedByLinked: number; // invalid fields whose aria-describedby / aria-errormessage has text
  focusInForm: boolean;
  focusOnInvalid: boolean;
  focused: string;
  emailRejected?: boolean;
  phoneRejected?: boolean;
  hasEmail: boolean;
  hasPhone: boolean;
  newErrorTexts: string[];
  newLiveTexts: string[];
  /** A request that would have sent the form was blocked. */
  submissionAttempted: boolean;
  blockedCount: number;
}

export const errorsShown = (p: PhaseResult) => p.invalidNative.length > 0 || p.ariaInvalid.length > 0 || p.newErrorTexts.length > 0 || p.newLiveTexts.length > 0;

export interface ValidationVerdict {
  status: 'pass' | 'warn' | 'fail';
  reason: string; // plain sentence for the evidence line
}

export function judgeValidation(empty?: PhaseResult, bad?: PhaseResult): ValidationVerdict {
  if (!empty) return { status: 'warn', reason: "couldn't be tested" };
  // Native browser validation stops the submit before any request; anything else that
  // tried to send means mistakes were not caught before sending.
  if (empty.submissionAttempted && empty.invalidNative.length === 0) {
    return { status: 'fail', reason: 'tried to send with every field empty (SiteProof blocked the request)' };
  }
  if (!errorsShown(empty)) {
    return { status: 'warn', reason: 'shows no error message when submitted empty' };
  }
  if (bad?.hasEmail) {
    if (bad.submissionAttempted && !bad.emailRejected) return { status: 'fail', reason: 'accepted "not-an-email" as an email address and tried to send' };
    if (!bad.emailRejected && !errorsShown(bad)) return { status: 'warn', reason: 'shows no error for a wrong email address' };
  }
  if (bad?.hasPhone && !bad.phoneRejected && !(bad.newErrorTexts.some((t) => /phone|number|digit|tel/i.test(t)))) {
    return { status: 'warn', reason: 'catches empty fields, but shows no error for a 2-digit phone number' };
  }
  return { status: 'pass', reason: bad?.hasEmail ? 'shows errors for empty fields and for a wrong email address' : 'shows errors for empty fields' };
}

export interface A11yVerdict {
  status: 'pass' | 'warn' | 'fail' | 'na';
  problems: string[];
  native: boolean;
}

export function judgeAccessibility(empty?: PhaseResult): A11yVerdict {
  if (!empty || !errorsShown(empty)) return { status: 'na', problems: ['no error messages appeared to test'], native: false };
  const native = empty.invalidNative.length > 0;
  const problems: string[] = [];
  if (native) {
    // The browser's own messages are announced and focus the first invalid field.
    if (!empty.focusOnInvalid) problems.push('focus does not move to the first wrong field');
    return { status: problems.length ? 'warn' : 'pass', problems, native };
  }
  const marked = empty.ariaInvalid.length > 0;
  const linked = empty.describedByLinked > 0 || empty.newLiveTexts.length > 0;
  if (!marked) problems.push('wrong fields are not marked aria-invalid');
  if (!linked) problems.push('error text is not linked to its field (aria-describedby) or announced (role="alert" / aria-live)');
  if (!empty.focusOnInvalid) problems.push('focus does not move to the first wrong field');
  const status = !marked && !linked ? 'fail' : problems.length ? 'warn' : 'pass';
  return { status, problems, native };
}
