import { expect, type Page } from '@playwright/test';
import { captureVisualSnapshot } from '../../../base';
import { enabled } from '../../../config';
import { control } from '../../../utils/controls';
import { PROJECT_ID, openProject } from '../project';
import { projectTab } from '../controls';

export async function openPeerReview(page: Page): Promise<void> {
  await openProject(page);
  await (await projectTab(page, 'peerreview', 'Peer Review')).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT_ID}/peerreview$`));
  await control('Peer reviews heading', [page.getByTestId('peerreview-heading'), page.getByRole('heading', { name: 'Peer Reviews', exact: true })]);
  const rows = page.getByTestId('peerreview-row').or(page.locator('.item').filter({ has: page.locator('.peerreview-list-title') }));
  await expect(rows.first()).toBeVisible();
  await captureVisualSnapshot(page, 'Projects peer review');

  if (enabled('projects.peerreview.discussion')) {
    const toggle = await control('Review discussion toggle', [page.getByTestId('peerreview-discussion-toggle'), page.getByRole('button', { name: /^(Show|Hide)$/ })]);
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    await control('Review discussion', [page.getByTestId('peerreview-discussion'), page.locator('.project-discussion-segment')]);
    await captureVisualSnapshot(page, 'Projects peer review discussion');
  }
  if (enabled('projects.peerreview.view')) {
    // First review is an explicit test-data choice; fallbacks stay inside that row.
    const row = rows.first();
    await (await control('Open selected review', [row.getByTestId('peerreview-open'), row.getByRole('button', { name: 'View Review', exact: true }), row.locator('button').filter({ has: page.locator('i.eye.icon') })])).click();
    const done = await control('Close review', [page.getByTestId('peerreview-done'), page.getByRole('dialog', { name: 'Peer Review', exact: true }).getByRole('button', { name: 'Done', exact: true })]);
    await page.mouse.move(0, 0);
    await expect(page.locator('.ui.popup')).toBeHidden();
    await captureVisualSnapshot(page, 'Projects peer review view');
    await done.click();
    await expect(done).toBeHidden();
  }
}
