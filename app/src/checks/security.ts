/**
 * Security checks: SEC-01..34. STUB — owned by the http-security agent.
 * See src/core/types.ts (CheckModule, ScanContext) and src/core/result.ts.
 */
import type { CheckModule } from '../core/types.js';

export const securityModule: CheckModule = {
  name: 'Security',
  covers: [],
  async run() {
    return [];
  },
};
