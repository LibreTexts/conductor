import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { detail } from './detail/base';
import { list } from './list/base';
import { peerReview } from './peerreview/base';
import { timeline } from './timeline/base';
import { enabled } from '../../config';

/**
 * Public entry for Projects flows. Outside callers import from here only.
 * Each part is its own flow in this folder that opens the project itself, so
 * any one can also run alone. Requires an authenticated context; starts and
 * ends at Home and never saves changes.
 */
export async function projects(page: Page): Promise<void> {
  if (!enabled('projects')) return;
  await page.goto('/home');
  if (enabled('projects.list')) await list(page);
  if (enabled('projects.detail')) await detail(page);
  if (enabled('projects.timeline')) await timeline(page);
  if (enabled('projects.peerreview')) await peerReview(page);
  await page.goto('/home');
  await expect(page).toHaveURL(/\/home$/);
}
