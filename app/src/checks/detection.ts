/**
 * Detection checks: DET-01..09 from ctx.detection. STUB — owned by the detection agent.
 * See src/core/types.ts (CheckModule, ScanContext) and src/core/result.ts.
 */
import type { CheckModule } from '../core/types.js';

export const detectionModule: CheckModule = {
  name: 'Detection',
  covers: [],
  async run() {
    return [];
  },
};
