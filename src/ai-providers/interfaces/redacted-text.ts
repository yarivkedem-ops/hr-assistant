declare const redactedBrand: unique symbol;

/** Text that has passed redaction. Only `redactForAI` produces this type. */
export type RedactedText = string & { readonly [redactedBrand]: true };

const RULES: readonly (readonly [RegExp, string])[] = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[EMAIL]'],
  [/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g, '[IBAN]'],
  [/\b(?:\d[ -]?){13,19}\b/g, '[CARD_OR_ACCOUNT]'],
  [/(?:\+972[- ]?|\b0)(?:[23489]|5\d|7\d)[- ]?\d{3}[- ]?\d{4}\b/g, '[PHONE]'],
  [/\+\d{1,3}[- ]?\d{2,4}[- ]?\d{3,4}[- ]?\d{3,4}\b/g, '[PHONE]'],
  [/\b\d{9}\b/g, '[ID_NUMBER]'],
  [/\b(?:bearer\s+)?eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/gi, '[TOKEN]'],
];

/**
 * Baseline data minimization before any AI call (Guide §6, ADR-005): masks emails,
 * phone numbers, 9-digit national-ID-like numbers, card/account and IBAN-like numbers
 * and JWTs. Callers must additionally pass internal IDs instead of names. This is a
 * floor, not a guarantee — it will be extended and regression-tested in M5.
 */
export function redactForAI(text: string): RedactedText {
  let out = text;
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out as RedactedText;
}
