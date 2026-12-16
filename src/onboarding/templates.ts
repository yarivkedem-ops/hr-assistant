import type { Employee } from '@hr/hris';

/**
 * SAMPLE onboarding templates (blocker B7: HR has not approved real templates). Versioned;
 * a case records the template ID and version it was created from. Tasks are checklist
 * items only — no task creates accounts, assigns licences or sends anything outside the
 * organization (ON-05).
 */
export type OwnerKind = 'new_hire' | 'manager' | 'hr' | 'it';
export type Visibility = 'all' | 'manager_hr' | 'hr_only';

export interface TemplateTask {
  readonly key: string;
  readonly title: { readonly he: string; readonly en: string };
  readonly ownerKind: OwnerKind;
  /** Calendar days relative to the start date (negative = before the first day). */
  readonly dueOffsetDays: number;
  readonly visibility: Visibility;
}

export interface OnboardingTemplate {
  readonly templateId: string;
  readonly version: number;
  readonly name: { readonly he: string; readonly en: string };
  /** Matching: all given criteria must hold; more criteria = more specific. */
  readonly appliesTo: {
    readonly departmentIds?: readonly string[];
    readonly jobTitles?: readonly string[];
    /** Location is not in the canonical HRIS model yet; templates cannot use it (M7-2). */
  };
  readonly tasks: readonly TemplateTask[];
  readonly isSample: true;
}

const t = (
  key: string,
  en: string,
  he: string,
  ownerKind: OwnerKind,
  dueOffsetDays: number,
  visibility: Visibility = 'all',
): TemplateTask => ({ key, title: { en, he }, ownerKind, dueOffsetDays, visibility });

const GENERAL_TASKS: readonly TemplateTask[] = [
  t(
    'verify_documents',
    'Check employment documents (sample)',
    'בדיקת מסמכי העסקה (דוגמה)',
    'hr',
    -5,
    'hr_only',
  ),
  t(
    'first_week_plan',
    'Prepare a first-week plan (sample)',
    'הכנת תוכנית לשבוע הראשון (דוגמה)',
    'manager',
    -3,
  ),
  t(
    'prepare_equipment',
    'Ask IT to prepare a laptop and access — checklist only (sample)',
    'בקשה ממערכות מידע להכין מחשב והרשאות — רשימת תיוג בלבד (דוגמה)',
    'it',
    -2,
    'manager_hr',
  ),
  t('welcome_meeting', 'Hold a welcome meeting (sample)', 'פגישת קבלת פנים (דוגמה)', 'manager', 0),
  t(
    'assign_buddy',
    'Assign an onboarding buddy (sample)',
    'הצמדת חונך/ת לקליטה (דוגמה)',
    'manager',
    0,
    'manager_hr',
  ),
  t(
    'code_of_conduct',
    'Read and acknowledge the code of conduct (sample)',
    'קריאה ואישור של קוד ההתנהגות (דוגמה)',
    'new_hire',
    3,
  ),
  t(
    'review_details',
    'Review your personal details in the HR system (sample)',
    'בדיקת הפרטים האישיים במערכת משאבי האנוש (דוגמה)',
    'new_hire',
    5,
  ),
];

export const TEMPLATES: readonly OnboardingTemplate[] = [
  {
    templateId: 'general',
    version: 1,
    name: { en: 'General onboarding (sample)', he: 'קליטה כללית (דוגמה)' },
    appliesTo: {},
    tasks: GENERAL_TASKS,
    isSample: true,
  },
  {
    templateId: 'operations',
    version: 1,
    name: { en: 'Operations onboarding (sample)', he: 'קליטה לתפעול (דוגמה)' },
    appliesTo: { departmentIds: ['dept-ops'] },
    tasks: [
      ...GENERAL_TASKS,
      t(
        'site_tour',
        'Give a site and safety tour (sample)',
        'סיור באתר והדרכת בטיחות (דוגמה)',
        'manager',
        1,
      ),
      t(
        'safety_training',
        'Complete the safety training (sample)',
        'השלמת הדרכת בטיחות (דוגמה)',
        'new_hire',
        7,
      ),
    ],
    isSample: true,
  },
  {
    templateId: 'operations-supervisor',
    version: 1,
    name: { en: 'Shift supervisor onboarding (sample)', he: 'קליטת אחראי/ת משמרת (דוגמה)' },
    appliesTo: { departmentIds: ['dept-ops'], jobTitles: ['Shift Supervisor'] },
    tasks: [
      ...GENERAL_TASKS,
      t(
        'site_tour',
        'Give a site and safety tour (sample)',
        'סיור באתר והדרכת בטיחות (דוגמה)',
        'manager',
        1,
      ),
      t(
        'safety_training',
        'Complete the safety training (sample)',
        'השלמת הדרכת בטיחות (דוגמה)',
        'new_hire',
        7,
      ),
      t(
        'supervisor_training',
        'Complete the shift-lead course (sample)',
        'השלמת קורס אחראי/ת משמרת (דוגמה)',
        'new_hire',
        14,
      ),
    ],
    isSample: true,
  },
  {
    templateId: 'it',
    version: 1,
    name: { en: 'IT department onboarding (sample)', he: 'קליטה למערכות מידע (דוגמה)' },
    appliesTo: { departmentIds: ['dept-it'] },
    tasks: [
      ...GENERAL_TASKS,
      t(
        'security_briefing',
        'Attend the security briefing (sample)',
        'השתתפות בתדריך אבטחת מידע (דוגמה)',
        'new_hire',
        2,
      ),
    ],
    isSample: true,
  },
];

const specificity = (tpl: OnboardingTemplate): number =>
  (tpl.appliesTo.departmentIds === undefined ? 0 : 1) +
  (tpl.appliesTo.jobTitles === undefined ? 0 : 2);

/** The most specific template whose criteria all match the employee (general as fallback). */
export function selectTemplate(
  employee: Pick<Employee, 'departmentId' | 'jobTitle'>,
  templates: readonly OnboardingTemplate[] = TEMPLATES,
): OnboardingTemplate {
  const matches = templates.filter(
    (tpl) =>
      (tpl.appliesTo.departmentIds === undefined ||
        tpl.appliesTo.departmentIds.includes(employee.departmentId)) &&
      (tpl.appliesTo.jobTitles === undefined ||
        tpl.appliesTo.jobTitles.includes(employee.jobTitle)),
  );
  const best = [...matches].sort(
    (a, b) => specificity(b) - specificity(a) || a.templateId.localeCompare(b.templateId),
  )[0];
  if (best === undefined) throw new Error('no onboarding template (a general template must exist)');
  return best;
}

export function findTemplate(templateId: string, version: number): OnboardingTemplate | undefined {
  return TEMPLATES.find((x) => x.templateId === templateId && x.version === version);
}
