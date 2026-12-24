/**
 * HTTP checks: HTTP-01..12. STUB — owned by the http-security agent.
 * See src/core/types.ts (CheckModule, ScanContext) and src/core/result.ts.
 */
import type { CheckModule } from '../core/types.js';

export const httpModule: CheckModule = {
  name: 'HTTP',
  covers: [],
  async run() {
    return [];
  },
};
