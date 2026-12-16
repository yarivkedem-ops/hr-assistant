import { z } from 'zod';

/**
 * Approved HR knowledge (PRD §5.3, ADR-011). An item is answerable only when it is
 * published, has a named approver and approval date, and today is inside its validity range.
 * Items are versioned; citations name the item, version, approval and effective dates.
 */
export const knowledgeStatuses = ['draft', 'approved', 'published', 'retired'] as const;

const isoDate = z.iso.date();
const localized = z.object({
  he: z.string().min(1).max(20_000),
  en: z.string().min(1).max(20_000),
});

export const knowledgeItemSchema = z.strictObject({
  itemId: z.string().regex(/^[A-Z]{2,5}-\d{3,6}$/),
  version: z.number().int().min(1),
  title: z.object({ he: z.string().min(1).max(200), en: z.string().min(1).max(200) }),
  /** Paragraphs separated by blank lines; each paragraph becomes a citable passage. */
  body: localized,
  status: z.enum(knowledgeStatuses),
  /** Who approved this version (an HRIS employee ID — never a name or email). */
  approvedBy: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/)
    .nullable(),
  approvedAt: isoDate.nullable(),
  validFrom: isoDate,
  validTo: isoDate.nullable(),
  /** Where it came from: local sample fixtures now; an approved SharePoint library later (B10). */
  source: z.strictObject({ kind: z.enum(['local_fixture']), ref: z.string().min(1).max(200) }),
  /** Sample content written for the demo — not company policy. */
  isSample: z.boolean(),
});
export type KnowledgeItem = z.infer<typeof knowledgeItemSchema>;

export type Ineligibility =
  'not_published' | 'no_approver' | 'not_yet_valid' | 'expired' | 'invalid_range';

/** Why an item may not be used for answers today (null = eligible). */
export function ineligibility(item: KnowledgeItem, today: string): Ineligibility | null {
  if (item.status !== 'published') return 'not_published';
  if (item.approvedBy === null || item.approvedAt === null) return 'no_approver';
  if (item.validTo !== null && item.validTo < item.validFrom) return 'invalid_range';
  if (today < item.validFrom) return 'not_yet_valid';
  if (item.validTo !== null && today > item.validTo) return 'expired';
  return null;
}

/** Read access to a knowledge store. Local fixtures now; SharePoint later (B10, approval needed). */
export interface KnowledgeSource {
  readonly name: string;
  listItems(): Promise<readonly KnowledgeItem[]>;
}
