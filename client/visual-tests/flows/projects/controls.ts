import type { Page } from '@playwright/test';
import { control } from '../../utils/controls';
import { PROJECT_ID } from './project';

export const projectButton = (page: Page, id: string, label: string) => control(label, [
  page.getByTestId(id), page.getByRole('button', { name: label, exact: true }),
]);
export const projectTab = (page: Page, tab: 'timeline' | 'peerreview', label: string) => control(label, [
  page.getByTestId(`project-${tab}`),
  // Only the main toolbar link; the Timeline shortcut in Tasks is a separate control.
  page.getByTestId('project-toolbar').or(page.locator('#project-toolbar')).locator(`a[href="/projects/${PROJECT_ID}/${tab}"]`),
]);
