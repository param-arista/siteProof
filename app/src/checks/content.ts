/**
 * Content checks: FUN-01..07, FUN-13. STUB — owned by the content-forms agent.
 * See src/core/types.ts (CheckModule, ScanContext) and src/core/result.ts.
 */
import type { CheckModule } from '../core/types.js';

export const contentModule: CheckModule = {
  name: 'Content',
  covers: [],
  async run() {
    return [];
  },
};
