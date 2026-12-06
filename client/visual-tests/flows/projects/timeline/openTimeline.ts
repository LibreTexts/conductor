import { expect, type Page } from '@playwright/test';
import { captureVisualSnapshot } from '../../../base';
import { projectTab } from '../controls';
import { control } from '../../../utils/controls';
import { PROJECT_ID, openProject } from '../project';

/** The project's Timeline tab. */
export async function openTimeline(page: Page): Promise<void> {
  await openProject(page);
  await (await projectTab(page, 'timeline', 'Timeline')).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT_ID}/timeline$`));
  await control('Timeline heading', [page.getByTestId('project-timeline-heading'), page.getByRole('heading', { name: 'Timeline', exact: true })]);
  await captureVisualSnapshot(page, 'Projects timeline');
}
