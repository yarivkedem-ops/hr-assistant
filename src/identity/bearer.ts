/** Compact JWS: three base64url segments. Bounded so oversized headers are rejected cheaply. */
const COMPACT_JWS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
export const MAX_TOKEN_LENGTH = 8_192;

export type BearerParseResult =
  | { readonly kind: 'missing' }
  | { readonly kind: 'malformed' }
  | { readonly kind: 'token'; readonly token: string };

/**
 * Strict `Authorization: Bearer <jws>` parsing. Exactly one header, one scheme, one token.
 * Tokens are accepted only from this header — never from query strings, cookies or bodies.
 */
export function parseBearer(header: string | string[] | undefined): BearerParseResult {
  if (header === undefined || header === '') return { kind: 'missing' };
  if (Array.isArray(header)) return { kind: 'malformed' };
  const match = /^Bearer ([^\s]+)$/i.exec(header);
  const token = match?.[1];
  if (token === undefined || token.length > MAX_TOKEN_LENGTH || !COMPACT_JWS.test(token)) {
    return { kind: 'malformed' };
  }
  return { kind: 'token', token };
}
