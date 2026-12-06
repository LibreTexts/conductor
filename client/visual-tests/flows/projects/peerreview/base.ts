import { enabled } from '../../../config';
import type { Page } from '@playwright/test';
import { readOnly } from '../project';
import { openPeerReview } from './openPeerReview';

/**
 * Public entry for the project peer review flow. Outside callers import from here only.
 */
export async function peerReview(page: Page): Promise<void> {
  if (!enabled('projects.peerreview')) return;
  await readOnly(page, () => openPeerReview(page));
}
