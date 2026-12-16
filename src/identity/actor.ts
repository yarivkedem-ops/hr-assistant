import type { EmployeeId } from '@hr/hris';

/**
 * Roles (ADR-008). Only these four come from the token's Entra app-role claim:
 * every validated tenant member is an `Employee`, and `Manager` is never assigned —
 * it is derived per record from the HRIS reporting line.
 */
export const roles = ['Employee', 'Manager', 'HR', 'HRAdmin', 'ITAdmin', 'Auditor'] as const;
export type Role = (typeof roles)[number];

export const assignableRoles = ['HR', 'HRAdmin', 'ITAdmin', 'Auditor'] as const;
export type AssignableRole = (typeof assignableRoles)[number];

/**
 * - `not_checked`: token validated, mapper not run (only in tests and tools).
 * - `linked`: the HRIS knows this person (active, on leave or pre-hire).
 * - `not_found`: no HRIS record for this oid (e.g. a contractor or service owner).
 * - `unavailable`: the HRIS could not answer; record access is denied, not guessed.
 * Terminated people never reach an actor: they are refused at authentication.
 */
export type EmployeeLink = 'not_checked' | 'linked' | 'not_found' | 'unavailable';

/** A validated, internal (non-guest) tenant member. Built fresh for every request. */
export interface AuthenticatedActor {
  readonly kind: 'user';
  /** Entra object ID (`oid`). The stable user key; never an email address. */
  readonly oid: string;
  readonly tenantId: string;
  /** `Employee` plus any assigned app roles. Never contains `Manager`. */
  readonly roles: readonly Role[];
  readonly scopes: readonly string[];
  /**
   * HRIS employee ID from the Identity Mapper (oid → employee). Null when the person is not
   * linked; record-level checks on employee data then deny.
   */
  readonly employeeId: EmployeeId | null;
  /** Outcome of the oid → employee lookup (see identity-mapper.ts). */
  readonly employeeLink: EmployeeLink;
  /**
   * Record scopes granted to HR staff (e.g. departments). Empty until a scope source is
   * approved, so HR has no record access by default.
   */
  readonly hrScopes: readonly string[];
}

/** Maps the raw `roles` claim to assignable roles. Unknown values are ignored, never trusted. */
export function rolesFromClaim(claim: unknown): Role[] {
  const assigned = new Set<Role>();
  if (Array.isArray(claim)) {
    for (const value of claim) {
      if ((assignableRoles as readonly unknown[]).includes(value)) {
        assigned.add(value as AssignableRole);
      }
    }
  }
  return ['Employee', ...[...assigned].sort()];
}
