/**
 * Versioned prompts (ADR-005, AI-02). Each prompt file is pinned by its SHA-256 here; a unit
 * test fails if a file changes without a new version (new file + new entry). The Mock AI
 * provider does not use prompts; a real provider will load them by id and version.
 */
export interface PromptRef {
  readonly id: string;
  readonly version: number;
  readonly file: string;
  readonly sha256: string;
}

export const PROMPTS: readonly PromptRef[] = [
  {
    id: 'intent-classification',
    version: 1,
    file: 'intent-classification.v1.md',
    sha256: 'ead0ba09b83082ed69cab085fca7f02ecdff0e57fd4431a9ef4dc3dfc67ef7f8',
  },
  {
    id: 'leave-extraction',
    version: 1,
    file: 'leave-extraction.v1.md',
    sha256: '27d7d463f907947d4c01add92b70a122c220e985a192fdd91d919814de437679',
  },
];
