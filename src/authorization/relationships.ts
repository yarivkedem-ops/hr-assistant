import type { EmployeeId } from '@hr/hris';
import type { AuthenticatedActor } from '@hr/identity';

/**
 * Reporting-line lookups used to derive the Manager relation per record (ADR-008).
 * Implemented over the HRIS provider in M3. Implementations must answer from the system
 * of record, never from request content, and may throw: authorize() then denies.
 */
export interface RelationshipResolver {
  isDirectManagerOf(actor: AuthenticatedActor, employeeId: EmployeeId): Promise<boolean>;
  hasDirectReports(actor: AuthenticatedActor): Promise<boolean>;
}

/**
 * Used until the HRIS-backed resolver exists (M3): nobody manages anyone, so every
 * `directReport` grant is denied. This is the fail-safe default, not a mock.
 */
export const noRelationships: RelationshipResolver = Object.freeze({
  isDirectManagerOf: () => Promise.resolve(false),
  hasDirectReports: () => Promise.resolve(false),
});
