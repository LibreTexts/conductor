import { expect, type Page } from '@playwright/test';
import { captureVisualSnapshot } from '../../../base';
import { enabled } from '../../../config';
import { control } from '../../../utils/controls';
import { openProject } from '../project';
import { projectButton } from '../controls';

/** Navigate as needed even when the detail snapshot is disabled. Never submits changes. */
export async function openProjectDetail(page: Page): Promise<void> {
  await openProject(page);
  await captureVisualSnapshot(page, 'Projects detail');
  if (enabled('projects.detail.properties')) {
    await (await projectButton(page, 'project-edit', 'Edit Properties')).click();
    const properties = await control('Project properties dialog', [
      page.getByTestId('project-properties-dialog'),
      page.locator('.ui.modal').filter({ hasText: 'Edit Project Properties' }),
    ]);
    const title = await control('Project title', [properties.getByTestId('project-title'), properties.locator('#project-title'), properties.getByPlaceholder('Enter the project title...')]);
    await expect(title).toHaveValue(/\S/);
    await expect(await control('Save project properties', [properties.getByTestId('project-properties-save'), properties.getByRole('button', { name: 'Save Changes', exact: true })])).toBeEnabled();
    await captureVisualSnapshot(page, 'Projects edit properties');
    await (await control('Cancel project properties', [properties.getByTestId('project-properties-cancel'), properties.getByRole('button', { name: 'Cancel', exact: true })])).click();
    await expect(properties).toBeHidden();
  }
  if (enabled('projects.detail.team')) {
    await (await projectButton(page, 'project-team', 'Manage Team')).click();
    const team = await control('Project team dialog', [page.getByTestId('project-team-dialog'), page.locator('.ui.modal').filter({ hasText: 'Manage Project Team' })]);
    await captureVisualSnapshot(page, 'Projects manage team');
    await (await control('Close project team', [team.getByTestId('project-team-close'), team.getByRole('button', { name: 'Close', exact: true })])).click();
    await expect(team).toBeHidden();
  }
  if (enabled('projects.detail.tools')) {
    const tools = await control('More project tools', [page.getByTestId('project-more-tools'), page.locator('[aria-label="More Tools"]')]);
    await tools.click();
    const flag = await control('Project flag option', [page.getByTestId('project-flag'), page.getByRole('option', { name: 'Flag Project', exact: true })]);
    await captureVisualSnapshot(page, 'Projects more tools');
    await page.keyboard.press('Escape');
    await expect(flag).toBeHidden();
  }
}
