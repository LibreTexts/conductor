import { expect, type Page } from '@playwright/test';
import { captureVisualSnapshot } from '../../../base';
import { control } from '../../../utils/controls';
import { PROJECT_ID, PROJECT_PATH } from '../project';

/** Home → My Projects, then the configured project. */
export async function openProjectsList(page: Page): Promise<void> {
  await page.goto('/home');
  await expect(page).toHaveURL(/\/home$/);
  const toggleCandidates = [page.getByTestId('navigation-toggle'), page.locator('button[aria-controls="mobile-nav-drawer"]'), page.getByRole('button', { name: /^(Open|Close) navigation menu$/ })];
  // Wait for the navbar before deciding whether this viewport uses a drawer.
  await expect(page.getByRole('navigation', { name: 'Main navigation', exact: true })).toBeVisible();
  const toggle = toggleCandidates.reduce((all, next) => all.or(next)).filter({ visible: true });
  if (await toggle.count()) {
    const button = await control('Navigation toggle', toggleCandidates);
    if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  }
  const nav = page.getByRole('navigation', { name: 'Main navigation', exact: true });
  await (await control('My Projects navigation', [nav.getByTestId('navigation-projects'), nav.locator('a[href="/projects"]'), nav.getByRole('link', { name: 'My Projects', exact: true })])).click();
  await expect(page).toHaveURL(/\/projects$/);
  if (await toggle.count() && await toggle.getAttribute('aria-expanded') === 'true') await (await control('Close navigation', toggleCandidates)).click();
  const projectLink = await control('Selected project', [page.locator(`a[href="${PROJECT_PATH}"]`), page.locator(`a[href="/projects/${PROJECT_ID}"]`)]);
  await captureVisualSnapshot(page, 'Projects list');
  await projectLink.click();
  await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT_ID}(\\?reviewer=true)?$`));
}
