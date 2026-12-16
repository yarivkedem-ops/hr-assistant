import type { AuthenticatedActor } from '@hr/identity';

/**
 * Which HR record scopes (department IDs) an HR actor holds. The approved default (M2-4)
 * is none: HR staff have no record access until a scope source is approved.
 */
export interface HrScopeResolver {
  scopesFor(actor: AuthenticatedActor): Promise<readonly string[]>;
}

export const noHrScopes: HrScopeResolver = Object.freeze({
  scopesFor: () => Promise.resolve(Object.freeze([]) as readonly string[]),
});

/**
 * DEMO ONLY (dev/test, config HR_SCOPES_DEMO): grants the listed departments to every actor
 * holding the HR role, so the HR exception queue can be exercised with synthetic data.
 */
export function demoHrScopes(departments: readonly string[]): HrScopeResolver {
  const frozen = Object.freeze([...departments]);
  return Object.freeze({
    scopesFor: (actor: AuthenticatedActor) =>
      Promise.resolve(
        actor.roles.includes('HR') ? frozen : (Object.freeze([]) as readonly string[]),
      ),
  });
}
