import {
  buildHRISProvider,
  defaultHrisResilience,
  type EmployeeId,
  type EntraObjectId,
} from '@hr/hris';
import { describeHrisContract } from './hris-contract';

const NOW = new Date('2026-12-16T10:00:00Z');

// The resilience layer must not change what any adapter promises: the same suite, wrapped.
describeHrisContract('MockHRISProvider behind the resilience layer', () => ({
  provider: buildHRISProvider(
    { providers: { hris: 'mock', ai: 'mock' }, hrisResilience: defaultHrisResilience },
    {},
    { now: () => NOW },
  ),
  expectMock: true,
  fixture: {
    employee: {
      oid: '11111111-1111-4111-8111-111111111111' as EntraObjectId,
      employeeId: 'E-1011' as EmployeeId,
    },
    managerId: 'E-1002' as EmployeeId,
    topLevelId: 'E-1001' as EmployeeId,
    unrelatedId: 'E-1003' as EmployeeId,
    unknownOid: '99999999-9999-4999-8999-999999999999' as EntraObjectId,
    unknownEmployeeId: 'E-9999' as EmployeeId,
    leaveTypeId: 'vacation',
    bookable: { startDate: '2027-06-06', endDate: '2027-06-08' },
    calendarRange: { from: '2026-12-01', to: '2027-03-31' },
  },
}));
