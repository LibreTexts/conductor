import { expect, type Page } from '@playwright/test';
import { captureVisualSnapshot } from '../../base';

export const PROJECT_ID = 'W1YJsDeypu';
export const PROJECT_PATH = `/projects/${PROJECT_ID}?reviewer=true`;

async function projectReady(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Project Properties', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Properties', exact: true })).toBeVisible();
}

/** Requires an authenticated context, starts and ends at Home; never saves changes. */
export async function projects(page: Page): Promise<void> {
  // Fail even in real-backend mode if a future edit accidentally introduces a write.
  const attemptedWrites: string[] = [];
  const blockWrites = async (route: import('@playwright/test').Route) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) {
      attemptedWrites.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      await route.abort();
      return;
    }
    await route.fallback();
  };
  await page.route(/\/api\/v1\//, blockWrites);
  try {
    await page.goto('/home');
    await expect(page).toHaveURL(/\/home$/);
    const navigationToggle = page.getByRole('button', { name: 'Open navigation menu', exact: true });
    if (await navigationToggle.isVisible()) await navigationToggle.click();
    await page.getByRole('link', { name: 'My Projects', exact: true }).first().click();
    await expect(page).toHaveURL(/\/projects$/);
    const closeNavigation = page.getByRole('button', { name: 'Close navigation menu', exact: true });
    if (await closeNavigation.isVisible()) await closeNavigation.click();
    const projectLink = page.locator(`a[href="${PROJECT_PATH}"]`);
    await expect(projectLink).toBeVisible();
    await captureVisualSnapshot(page, 'Projects list');
    await projectLink.click();
    await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT_ID}\\?reviewer=true$`));
    await projectReady(page);
    await captureVisualSnapshot(page, 'Projects detail');

    await page.getByRole('button', { name: 'Edit Properties', exact: true }).click();
    const properties = page.locator('.ui.modal').filter({ hasText: 'Edit Project Properties' });
    await expect(properties).toBeVisible();
    await expect(properties.getByPlaceholder('Enter the project title...')).toHaveValue(/\S/);
    await expect(properties.getByRole('button', { name: 'Save Changes', exact: true })).toBeEnabled();
    await captureVisualSnapshot(page, 'Projects edit properties');
    await properties.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(properties).toBeHidden();

    await page.getByRole('button', { name: 'Manage Team', exact: true }).click();
    const team = page.locator('.ui.modal.visible');
    await expect(team).toBeVisible();
    await expect(team.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
    await captureVisualSnapshot(page, 'Projects manage team');
    await team.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(team).toBeHidden();

    await page.locator(`a[href="/projects/${PROJECT_ID}/timeline"]`).first().click();
    await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT_ID}/timeline$`));
    await expect(page.getByRole('heading', { name: 'Timeline', exact: true })).toBeVisible();
    await captureVisualSnapshot(page, 'Projects timeline');

    await page.goto(PROJECT_PATH);
    await projectReady(page);
    await page.locator(`a[href="/projects/${PROJECT_ID}/peerreview"]`).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT_ID}/peerreview$`));
    await expect(page.getByRole('heading', { name: 'Peer Reviews', exact: true })).toBeVisible();
    await captureVisualSnapshot(page, 'Projects peer review');

    await page.goto(PROJECT_PATH);
    await projectReady(page);
    await page.getByText('More Tools', { exact: true }).click();
    await expect(page.getByRole('option', { name: 'Flag Project' })).toBeVisible();
    await captureVisualSnapshot(page, 'Projects more tools');
    await page.goto('/home');
    await expect(page).toHaveURL(/\/home$/);
    expect(attemptedWrites, 'Project visual coverage must not submit mutations').toEqual([]);
  } finally {
    if (!page.isClosed()) await page.unroute(/\/api\/v1\//, blockWrites);
  }
}
