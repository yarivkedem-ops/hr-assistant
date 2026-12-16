import type { EmployeeId } from '@hr/hris';
import type { AuthenticatedActor, Role } from '@hr/identity';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { TEST_TENANT_ID } from './test-config';

export const emp = (id: string): EmployeeId => id as EmployeeId;

/** Builds a synthetic actor directly (bypassing token validation) for policy tests. */
export function actor(
  extra: Partial<Omit<AuthenticatedActor, 'roles'>> & { roles?: Role[] } = {},
): AuthenticatedActor {
  return {
    kind: 'user',
    oid: SYNTHETIC_OIDS.employee,
    tenantId: TEST_TENANT_ID,
    scopes: ['access_as_user'],
    employeeId: null,
    hrScopes: [],
    ...extra,
    employeeLink: extra.employeeLink ?? (extra.employeeId ? 'linked' : 'not_checked'),
    roles: ['Employee', ...(extra.roles ?? [])],
  };
}
