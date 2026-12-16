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
 * Nobody manages anyone, so every `directReport` grant is denied. A fail-safe for tests
 * and tools; the API uses {@link hrisRelationships} (M3).
 */
export const noRelationships: RelationshipResolver = Object.freeze({
  isDirectManagerOf: () => Promise.resolve(false),
  hasDirectReports: () => Promise.resolve(false),
});
