import { expect, type Page, type Route } from '@playwright/test';
import { visualConfig } from '../../config';
import { control } from '../../utils/controls';

/** The project every Projects flow opens (mocked by mocks/fixtures/project.ts). */
export const PROJECT_ID = visualConfig.projectID;
export const PROJECT_PATH = `/projects/${PROJECT_ID}?reviewer=true`;

/**
 * The project page, open and ready. Every Projects sub-flow starts here, so
 * each one can run on its own; it stays put if the page is already open.
 */
export async function openProject(page: Page): Promise<void> {
  if (!page.url().endsWith(PROJECT_PATH)) await page.goto(PROJECT_PATH);
  await control('Project properties heading', [page.getByTestId('project-properties-heading'), page.getByRole('heading', { name: 'Project Properties', exact: true })]);
  await control('Edit project', [page.getByTestId('project-edit'), page.getByRole('button', { name: 'Edit Properties', exact: true })]);
}

/**
 * Runs a Projects flow with API writes blocked, and fails it if one was tried,
 * so the flows stay read-only even against a real backend.
 */
export async function readOnly(page: Page, flow: () => Promise<void>): Promise<void> {
  const attemptedWrites: string[] = [];
  const blockWrites = async (route: Route) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) {
      attemptedWrites.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      await route.abort();
      return;
    }
    await route.fallback();
  };
  await page.route(/\/api\/v1\//, blockWrites);
  try {
    await flow();
  } finally {
    if (!page.isClosed()) await page.unroute(/\/api\/v1\//, blockWrites);
  }
  expect(attemptedWrites, 'Project visual coverage must not submit mutations').toEqual([]);
}
