/** Every check module, in report order. Heavy modules run one at a time. */
import type { CheckModule } from '../core/types.js';
import { accessibilityModule } from './accessibility.js';
import { contentModule } from './content.js';
import { detectionModule } from './detection.js';
import { devicesModule } from './devices.js';
import { formsModule } from './forms.js';
import { httpModule } from './http.js';
import { performanceModule } from './performance.js';
import { responsiveModule } from './responsive.js';
import { securityModule } from './security.js';
import { seoModule } from './seo.js';

export const MODULES: CheckModule[] = [
  detectionModule,
  httpModule,
  securityModule,
  seoModule,
  contentModule,
  formsModule,
  accessibilityModule,
  responsiveModule,
  devicesModule,
  performanceModule,
];
