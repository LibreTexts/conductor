import { enabled } from '../../../config';
import type { Page } from '@playwright/test';
import { readOnly } from '../project';
import { openProjectDetail } from './openProjectDetail';

/**
 * Public entry for the project page flow. Outside callers import from here only.
 */
export async function detail(page: Page): Promise<void> {
  if (!enabled('projects.detail')) return;
  await readOnly(page, () => openProjectDetail(page));
}
