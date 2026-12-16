/**
 * Audit model (ADR-009). Events are append-only and carry no free text, names, emails,
 * tokens or request content — only identifiers, codes and allow-listed metadata.
 */
export const auditResults = ['allowed', 'denied', 'rejected', 'succeeded', 'failed'] as const;
export type AuditResult = (typeof auditResults)[number];

export const actorTypes = ['user', 'anonymous', 'system'] as const;
export type ActorType = (typeof actorTypes)[number];

export interface AuditEvent {
  /** Entra `oid` for users; null when the caller could not be identified. */
  readonly actorId: string | null;
  readonly actorType: ActorType;
  /** Dotted code, e.g. `leave.request.read` or `auth.token.validate`. */
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly result: AuditResult;
  readonly correlationId: string;
  /** Passed through {@link redactMetadata} before storage. */
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface StoredAuditEvent extends Omit<AuditEvent, 'metadata'> {
  readonly id: string;
  readonly occurredAt: string;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
}

export interface AuditSink {
  record(event: AuditEvent): Promise<void>;
}

export interface AuditQuery {
  readonly limit: number;
  /** Return events strictly older than this sequence number (keyset pagination). */
  readonly beforeSeq?: number;
}

export interface AuditReader {
  list(query: AuditQuery): Promise<{ events: StoredAuditEvent[]; nextBeforeSeq: number | null }>;
}

/** Metadata keys that may be stored. Anything else is dropped. */
export const METADATA_KEYS = [
  'reason',
  'relation',
  'method',
  'route',
  'status',
  'requiredScope',
  'count',
] as const;

/** Codes and route templates only: no spaces, no `@`, bounded length. */
const SAFE_VALUE = /^[A-Za-z0-9_.:/{}-]{0,128}$/;
export const REDACTED = '[REDACTED]';

/**
 * Keeps allow-listed keys with primitive, code-like values. Any string that is not
 * code-like (free text, an email, a name) is replaced, so personal data cannot reach the
 * audit table by accident.
 */
export function redactMetadata(
  metadata: Readonly<Record<string, unknown>> | undefined,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (metadata === undefined) return out;
  for (const key of METADATA_KEYS) {
    if (!Object.hasOwn(metadata, key)) continue;
    const value = metadata[key];
    if (typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'string') out[key] = SAFE_VALUE.test(value) ? value : REDACTED;
  }
  return out;
}

const CODE = /^[a-z][a-z0-9_.-]{0,63}$/;
const ENTITY_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

/** Normalizes an event to the stored shape; throws on values the schema would refuse. */
export function normalizeEvent(event: AuditEvent): AuditEvent & {
  readonly metadata: Record<string, string | number | boolean>;
} {
  if (!CODE.test(event.action)) throw new Error('audit action must be a code');
  if (!CODE.test(event.entityType)) throw new Error('audit entityType must be a code');
  if (event.entityId !== null && !ENTITY_ID.test(event.entityId)) {
    throw new Error('audit entityId must be an identifier');
  }
  return { ...event, metadata: redactMetadata(event.metadata) };
}
