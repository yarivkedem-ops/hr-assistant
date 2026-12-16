/**
 * SYNTHETIC SEED DATA — fictional people in a fictional organization.
 *
 * Every name carries "(demo)". Leave types, entitlements and the calendar are SAMPLES, not
 * company policy (blocker B6). Object IDs are made up and belong to no real tenant.
 */
import type { EmployeeId, EntraObjectId } from '../interfaces/ids';
import type { EmploymentStatus, LeaveRequestStatus, LeaveType } from '../model/canonical';

export const MOCK_SYSTEM_ID = 'mock-hris';

const e = (id: string): EmployeeId => id as EmployeeId;
const o = (id: string): EntraObjectId => id as EntraObjectId;

/**
 * Object IDs of the fictional people used by tests and `npm run dev:token`. They match
 * SYNTHETIC_OIDS in src/identity/testing (a unit test keeps the two in sync).
 */
export const MOCK_OIDS = {
  employee: o('11111111-1111-4111-8111-111111111111'), // E-1011, Operations
  hr: o('22222222-2222-4222-8222-222222222222'), // E-1031, People & HR
  hrAdmin: o('33333333-3333-4333-8333-333333333333'), // E-1004, head of People & HR
  itAdmin: o('44444444-4444-4444-8444-444444444444'), // E-1041, IT
  auditor: o('55555555-5555-4555-8555-555555555555'), // E-1022, Finance
  manager: o('77777777-7777-4777-8777-777777777777'), // E-1002, head of Operations
  terminated: o('88888888-8888-4888-8888-888888888888'), // E-1052, terminated
} as const;

export interface SeedDepartment {
  readonly id: string;
  readonly name: { readonly he: string; readonly en: string };
}

export const DEPARTMENTS: readonly SeedDepartment[] = [
  { id: 'dept-exec', name: { he: 'הנהלה', en: 'Management' } },
  { id: 'dept-ops', name: { he: 'תפעול', en: 'Operations' } },
  { id: 'dept-fin', name: { he: 'כספים', en: 'Finance' } },
  { id: 'dept-people', name: { he: 'משאבי אנוש', en: 'People & HR' } },
  { id: 'dept-it', name: { he: 'מערכות מידע', en: 'IT' } },
];

export interface SeedEmployee {
  readonly employeeId: EmployeeId;
  readonly entraObjectId: EntraObjectId | null;
  readonly displayName: string;
  readonly jobTitle: string;
  readonly departmentId: string;
  readonly managerId: EmployeeId | null;
  readonly employmentStatus: EmploymentStatus;
  readonly statusSince: string;
  readonly hireDate: string;
  /** Annual sample vacation entitlement in days. */
  readonly vacationDays: number;
}

/** Deterministic made-up object ID for people without a named test identity. */
const generatedOid = (n: number): EntraObjectId =>
  o(`a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`);

const p = (
  n: number,
  displayName: string,
  jobTitle: string,
  departmentId: string,
  managerId: number | null,
  hireDate: string,
  vacationDays: number,
  extra: Partial<Pick<SeedEmployee, 'entraObjectId' | 'employmentStatus' | 'statusSince'>> = {},
): SeedEmployee => ({
  employeeId: e(`E-${n}`),
  entraObjectId: extra.entraObjectId === undefined ? generatedOid(n) : extra.entraObjectId,
  displayName: `${displayName} (demo)`,
  jobTitle,
  departmentId,
  managerId: managerId === null ? null : e(`E-${managerId}`),
  employmentStatus: extra.employmentStatus ?? 'active',
  statusSince: extra.statusSince ?? hireDate,
  hireDate,
  vacationDays,
});

/** Three levels: chief executive → department heads → staff (22 people). */
export const EMPLOYEES: readonly SeedEmployee[] = [
  // Level 1
  p(1001, 'Ronit Avidan', 'Chief Executive', 'dept-exec', null, '2015-03-01', 24),
  // Level 2 — department heads
  p(1002, 'Eitan Barak', 'Head of Operations', 'dept-ops', 1001, '2017-06-11', 22, {
    entraObjectId: MOCK_OIDS.manager,
  }),
  p(1003, 'Michal Dror', 'Head of Finance', 'dept-fin', 1001, '2018-01-07', 21),
  p(1004, 'Yael Hadar', 'Head of People & HR', 'dept-people', 1001, '2016-09-04', 22, {
    entraObjectId: MOCK_OIDS.hrAdmin,
  }),
  p(1005, 'Omer Kedar', 'Head of IT', 'dept-it', 1001, '2019-02-17', 20),
  // Level 3 — Operations
  p(1011, 'Noa Levin', 'Operations Coordinator', 'dept-ops', 1002, '2021-04-18', 16, {
    entraObjectId: MOCK_OIDS.employee,
  }),
  p(1012, 'Daniel Mor', 'Logistics Specialist', 'dept-ops', 1002, '2022-08-01', 15),
  p(1013, 'Shira Nahum', 'Operations Analyst', 'dept-ops', 1002, '2020-11-15', 17),
  p(1014, 'Amit Oren', 'Field Technician', 'dept-ops', 1002, '2023-03-05', 14),
  p(1015, 'Lior Peretz', 'Shift Supervisor', 'dept-ops', 1002, '2019-07-21', 18),
  p(1016, 'Tamar Ronen', 'Operations Planner', 'dept-ops', 1002, '2022-01-09', 15, {
    employmentStatus: 'on_leave',
    statusSince: '2026-11-01',
  }),
  // Level 3 — Finance
  p(1021, 'Gal Shani', 'Accountant', 'dept-fin', 1003, '2021-10-03', 16),
  p(1022, 'Hila Tal', 'Internal Controller', 'dept-fin', 1003, '2018-05-13', 19, {
    entraObjectId: MOCK_OIDS.auditor,
  }),
  p(1023, 'Yoav Uziel', 'Payroll Specialist', 'dept-fin', 1003, '2024-02-04', 14),
  // Level 3 — People & HR
  p(1031, 'Maya Vardi', 'HR Business Partner', 'dept-people', 1004, '2020-06-14', 17, {
    entraObjectId: MOCK_OIDS.hr,
  }),
  p(1032, 'Itai Weiss', 'Recruiter', 'dept-people', 1004, '2023-09-10', 14),
  p(1033, 'Rotem Yaron', 'HR Operations Specialist', 'dept-people', 1004, '2022-04-24', 15),
  // Level 3 — IT
  p(1041, 'Ben Zohar', 'Systems Administrator', 'dept-it', 1005, '2021-01-10', 16, {
    entraObjectId: MOCK_OIDS.itAdmin,
  }),
  p(1042, 'Adi Amir', 'Service Desk Lead', 'dept-it', 1005, '2022-10-16', 15),
  p(1043, 'Nir Bachar', 'Security Engineer', 'dept-it', 1005, '2023-12-03', 14),
  // Lifecycle edge cases
  p(1051, 'Keren Dagan', 'Operations Coordinator', 'dept-ops', 1002, '2027-01-17', 14, {
    entraObjectId: null,
    employmentStatus: 'pre_hire',
    statusSince: '2026-12-01',
  }),
  p(1052, 'Asaf Eliav', 'Financial Analyst', 'dept-fin', 1003, '2019-04-07', 17, {
    entraObjectId: MOCK_OIDS.terminated,
    employmentStatus: 'terminated',
    statusSince: '2026-10-31',
  }),
];

const sample = { externalSystemId: MOCK_SYSTEM_ID, isMock: true, isSample: true } as const;

/** SAMPLE leave types and parameters — not company policy (B6). */
export const LEAVE_TYPES: readonly LeaveType[] = [
  {
    ...sample,
    externalRecordId: 'leave-type/vacation',
    leaveTypeId: 'vacation',
    name: { he: 'חופשה (דוגמה)', en: 'Vacation (sample)' },
    unit: 'day',
    allowsPartialDay: true,
    tracksBalance: true,
    minNoticeDays: 3,
    maxConsecutiveDays: 21,
    allowsNegativeBalance: false,
    requiresApproval: true,
  },
  {
    ...sample,
    externalRecordId: 'leave-type/sick',
    leaveTypeId: 'sick',
    name: { he: 'מחלה (דוגמה)', en: 'Sick leave (sample)' },
    unit: 'day',
    allowsPartialDay: true,
    tracksBalance: true,
    minNoticeDays: 0,
    maxConsecutiveDays: null,
    allowsNegativeBalance: false,
    requiresApproval: false,
  },
  {
    ...sample,
    externalRecordId: 'leave-type/unpaid',
    leaveTypeId: 'unpaid',
    name: { he: 'חופשה ללא תשלום (דוגמה)', en: 'Unpaid leave (sample)' },
    unit: 'day',
    allowsPartialDay: false,
    tracksBalance: false,
    minNoticeDays: 14,
    maxConsecutiveDays: 30,
    allowsNegativeBalance: false,
    requiresApproval: true,
  },
];

/** Sample annual sick-leave entitlement in days. */
export const SICK_DAYS_PER_YEAR = 18;

/** SAMPLE calendar: Sunday–Thursday working week; made-up holiday dates. */
export const WORKING_WEEKDAYS: readonly number[] = [7, 1, 2, 3, 4];
export const HOLIDAYS: readonly {
  date: string;
  name: { he: string; en: string };
  halfDay: boolean;
}[] = [
  { date: '2026-09-21', name: { he: 'חג לדוגמה א', en: 'Sample holiday A' }, halfDay: false },
  { date: '2026-09-22', name: { he: 'חג לדוגמה א', en: 'Sample holiday A' }, halfDay: false },
  {
    date: '2026-12-31',
    name: { he: 'ערב סוף שנה (דוגמה)', en: 'Sample year-end eve' },
    halfDay: true,
  },
  { date: '2027-01-14', name: { he: 'חג לדוגמה ב', en: 'Sample holiday B' }, halfDay: false },
  { date: '2027-03-23', name: { he: 'חג לדוגמה ג', en: 'Sample holiday C' }, halfDay: false },
  {
    date: '2027-04-22',
    name: { he: 'ערב חג לדוגמה ד', en: 'Sample holiday D eve' },
    halfDay: true,
  },
  { date: '2027-04-23', name: { he: 'חג לדוגמה ד', en: 'Sample holiday D' }, halfDay: false },
];

export interface SeedLeaveRequest {
  readonly id: string;
  readonly employee: number;
  readonly leaveTypeId: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly partialDay?: 'first_half' | 'second_half';
  readonly status: Exclude<LeaveRequestStatus, 'draft'>;
  readonly createdAt: string;
  readonly decidedAt?: string;
  readonly comment?: string;
  readonly decisionComment?: string;
}

/** A spread of statuses so managers, employees and HR all have something to see. */
export const LEAVE_REQUESTS: readonly SeedLeaveRequest[] = [
  {
    id: 'LR-0001',
    employee: 1011,
    leaveTypeId: 'vacation',
    startDate: '2026-08-02',
    endDate: '2026-08-06',
    status: 'approved',
    createdAt: '2026-07-01T08:00:00.000Z',
    decidedAt: '2026-07-02T09:30:00.000Z',
  },
  {
    id: 'LR-0002',
    employee: 1011,
    leaveTypeId: 'sick',
    startDate: '2026-10-11',
    endDate: '2026-10-11',
    status: 'approved',
    createdAt: '2026-10-11T06:10:00.000Z',
  },
  {
    id: 'LR-0003',
    employee: 1012,
    leaveTypeId: 'vacation',
    startDate: '2026-12-27',
    endDate: '2026-12-29',
    status: 'pending_approval',
    createdAt: '2026-12-10T10:00:00.000Z',
    comment: 'Family event (demo)',
  },
  {
    id: 'LR-0004',
    employee: 1013,
    leaveTypeId: 'vacation',
    startDate: '2027-01-03',
    endDate: '2027-01-07',
    status: 'pending_approval',
    createdAt: '2026-12-12T12:00:00.000Z',
  },
  {
    id: 'LR-0005',
    employee: 1014,
    leaveTypeId: 'unpaid',
    startDate: '2027-02-07',
    endDate: '2027-02-11',
    status: 'needs_information',
    createdAt: '2026-12-01T07:45:00.000Z',
    decidedAt: '2026-12-02T11:00:00.000Z',
    decisionComment: 'Please confirm the dates against the shift plan (demo)',
  },
  {
    id: 'LR-0006',
    employee: 1021,
    leaveTypeId: 'vacation',
    startDate: '2026-11-01',
    endDate: '2026-11-02',
    status: 'rejected',
    createdAt: '2026-10-20T09:00:00.000Z',
    decidedAt: '2026-10-21T14:00:00.000Z',
    decisionComment: 'Quarter close (demo)',
  },
  {
    id: 'LR-0007',
    employee: 1022,
    leaveTypeId: 'vacation',
    startDate: '2026-09-06',
    endDate: '2026-09-06',
    partialDay: 'first_half',
    status: 'cancelled',
    createdAt: '2026-08-25T08:20:00.000Z',
    decidedAt: '2026-08-30T08:00:00.000Z',
  },
  {
    id: 'LR-0008',
    employee: 1002,
    leaveTypeId: 'vacation',
    startDate: '2027-01-10',
    endDate: '2027-01-12',
    status: 'pending_approval',
    createdAt: '2026-12-14T15:30:00.000Z',
  },
  {
    id: 'LR-0009',
    employee: 1031,
    leaveTypeId: 'vacation',
    startDate: '2026-12-20',
    endDate: '2026-12-21',
    status: 'approved',
    createdAt: '2026-12-03T10:00:00.000Z',
    decidedAt: '2026-12-04T08:15:00.000Z',
  },
  {
    id: 'LR-0010',
    employee: 1042,
    leaveTypeId: 'sick',
    startDate: '2026-12-14',
    endDate: '2026-12-14',
    status: 'approved',
    createdAt: '2026-12-14T06:30:00.000Z',
  },
];
