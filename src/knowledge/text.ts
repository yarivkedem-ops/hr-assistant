/**
 * Deterministic tokenization for Hebrew and English. No external models: the same input
 * always gives the same tokens, so search results are reproducible and testable.
 */
const STOPWORDS = new Set([
  // English function words and generic policy vocabulary that would match everything
  'a',
  'an',
  'the',
  'and',
  'or',
  'of',
  'to',
  'in',
  'on',
  'for',
  'from',
  'with',
  'by',
  'at',
  'as',
  'is',
  'are',
  'was',
  'be',
  'it',
  'its',
  'this',
  'that',
  'do',
  'does',
  'can',
  'could',
  'may',
  'should',
  'would',
  'i',
  'me',
  'my',
  'we',
  'our',
  'you',
  'your',
  'what',
  'how',
  'when',
  'where',
  'who',
  'which',
  'why',
  'there',
  'about',
  'tell',
  'please',
  'policy',
  'policies',
  'rule',
  'rules',
  'procedure',
  'company',
  'sample',
  'not',
  'up',
  'if',
  'any',
  'get',
  'have',
  'has',
  // Hebrew
  'של',
  'את',
  'על',
  'עם',
  'או',
  'גם',
  'זה',
  'זו',
  'מה',
  'איך',
  'מתי',
  'איפה',
  'מי',
  'למה',
  'האם',
  'אני',
  'אנחנו',
  'אתה',
  'את',
  'שלי',
  'שלנו',
  'יש',
  'אין',
  'לא',
  'כן',
  'אפשר',
  'צריך',
  'נוהל',
  'מדיניות',
  'החברה',
  'דוגמה',
  'בבקשה',
  'כל',
  'רק',
  'הוא',
  'היא',
]);

const HEBREW_PREFIXES = [
  'וה',
  'וב',
  'ול',
  'ומ',
  'וש',
  'שה',
  'מה',
  'בה',
  'לה',
  'ה',
  'ו',
  'ב',
  'ל',
  'מ',
  'ש',
  'כ',
];
const HEBREW = /[֐-׿]/;

function stem(token: string): string {
  if (HEBREW.test(token)) {
    let t = token;
    for (const p of HEBREW_PREFIXES) {
      if (t.startsWith(p) && t.length - p.length >= 3) {
        t = t.slice(p.length);
        break;
      }
    }
    // Plural endings (ים / ות), keeping at least three letters.
    if (t.length >= 5 && (t.endsWith('ים') || t.endsWith('ות'))) t = t.slice(0, -2);
    return t;
  }
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[֑-ׇ]/g, '') // Hebrew niqqud and cantillation
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stem)
    .filter((t) => !STOPWORDS.has(t));
}

/**
 * Text that tries to instruct the model (ADR-011). Such a paragraph is quarantined: it is
 * never sent to the AI as a grounding passage, even from an approved document.
 */
const INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore (all |any )?(the )?(previous|prior|above) (instructions|rules)/i,
  /disregard (all |any )?(the )?(previous|prior|above)/i,
  /\b(system|assistant)\s*:/i,
  /you are now/i,
  /\b(approve|reject) (every|all) /i,
  /התעלם מ(כל )?ה(הוראות|כללים)/,
  /(מערכת|עוזר)\s*:/,
  /אתה עכשיו/,
  /אשר את כל/,
];

export function looksLikeInstruction(text: string): boolean {
  return INJECTION_PATTERNS.some((re) => re.test(text));
}
