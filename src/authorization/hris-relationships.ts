import type { EmployeeId, HRISProvider, HrisResult } from '@hr/hris';
import type { AuthenticatedActor } from '@hr/identity';
import { currentCorrelationId } from '@hr/observability';
import type { RelationshipResolver } from './relationships';

class RelationshipLookupFailed extends Error {}

/** not_found / not_supported mean "no such relation"; anything else must not be guessed. */
function answer<T>(res: HrisResult<T>, otherwise: boolean, decide: (data: T) => boolean): boolean {
  if (res.ok) return decide(res.data);
  if (res.error === 'not_found' || res.error === 'not_supported') return otherwise;
  // unavailable / timeout / conflict / rejected → authorize() denies (fail closed).
  throw new RelationshipLookupFailed(res.error);
}

/**
 * The derived Manager relation, answered by the HRIS reporting line (ADR-008). Asked per
 * request and per record: nothing is cached, so a reorganisation applies immediately.
 */
export function hrisRelationships(hris: HRISProvider): RelationshipResolver {
  const ctx = () => ({ correlationId: currentCorrelationId() ?? 'relationships' });
  return {
    async isDirectManagerOf(actor: AuthenticatedActor, employeeId: EmployeeId): Promise<boolean> {
      if (actor.employeeId === null) return false;
      const managerOf = actor.employeeId;
      return answer(
        await hris.getManager(employeeId, ctx()),
        false,
        (rel) => rel?.managerId === managerOf,
      );
    },
    async hasDirectReports(actor: AuthenticatedActor): Promise<boolean> {
      if (actor.employeeId === null) return false;
      return answer(
        await hris.listDirectReports(actor.employeeId, ctx()),
        false,
        (ids) => ids.length > 0,
      );
    },
  };
}
