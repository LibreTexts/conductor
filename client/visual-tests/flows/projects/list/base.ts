import { enabled } from '../../../config';
import type { Page } from '@playwright/test';
import { readOnly } from '../project';
import { openProjectsList } from './openProjectsList';

/**
 * Public entry for the projects list flow. Outside callers import from here only.
 */
export async function list(page: Page): Promise<void> {
  if (!enabled('projects.list')) return;
  await readOnly(page, () => openProjectsList(page));
}
