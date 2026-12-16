import type { EntraObjectId, HRISProvider } from '@hr/hris';
import { currentCorrelationId } from '@hr/observability';
import type { AuthenticatedActor } from './actor';

export type LinkOutcome =
  | { readonly kind: 'actor'; readonly actor: AuthenticatedActor }
  /** The HRIS says this person has left: refuse access (decision M3-1). */
  | { readonly kind: 'terminated'; readonly employeeId: string };

/**
 * Identity Mapper (ADR-006): Entra object ID → HRIS employee ID. The oid is the only key —
 * never an email or a display name. Runs once per request; nothing is cached across
 * requests, so an HRIS change (new manager, termination) applies immediately.
 */
export interface IdentityMapper {
  link(actor: AuthenticatedActor): Promise<LinkOutcome>;
}

/** Leaves the actor unlinked. For tests and tools that do not involve the HRIS. */
export const noIdentityLink: IdentityMapper = Object.freeze({
  link: (actor: AuthenticatedActor) => Promise.resolve({ kind: 'actor' as const, actor }),
});

const withLink = (
  actor: AuthenticatedActor,
  employeeLink: AuthenticatedActor['employeeLink'],
  employeeId: AuthenticatedActor['employeeId'] = null,
): LinkOutcome => ({ kind: 'actor', actor: Object.freeze({ ...actor, employeeId, employeeLink }) });

export function createHrisIdentityMapper(hris: HRISProvider): IdentityMapper {
  return {
    async link(actor: AuthenticatedActor): Promise<LinkOutcome> {
      const res = await hris.getEmployeeByIdentity(actor.oid as EntraObjectId, {
        correlationId: currentCorrelationId() ?? 'identity-mapper',
      });
      if (!res.ok) {
        // not_found / not_supported: a valid tenant member the HRIS does not know.
        if (res.error === 'not_found' || res.error === 'not_supported') {
          return withLink(actor, 'not_found');
        }
        return withLink(actor, 'unavailable');
      }
      if (res.data.employmentStatus === 'terminated') {
        return { kind: 'terminated', employeeId: res.data.employeeId };
      }
      return withLink(actor, 'linked', res.data.employeeId);
    },
  };
}
