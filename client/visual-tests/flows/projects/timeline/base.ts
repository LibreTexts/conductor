import { enabled } from '../../../config';
import type { Page } from '@playwright/test';
import { readOnly } from '../project';
import { openTimeline } from './openTimeline';

/**
 * Public entry for the project timeline flow. Outside callers import from here only.
 */
export async function timeline(page: Page): Promise<void> {
  if (!enabled('projects.timeline')) return;
  await readOnly(page, () => openTimeline(page));
}
