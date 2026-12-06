import { test } from '@playwright/test';
import { stabilizeAppShell } from './base';
import { loginWithFallbackAuth } from './flows/loginWithFallbackAuth';
import { commons } from './flows/commons/base';
import { projects } from './flows/projects/base';
import { enabled, visualConfig } from './config';
import { captureCount } from '../../shared/visual-test-config';

/**
 * Default visual journey (what CI / `npm run test:visual*` runs).
 * One browser, one flow, multiple Percy/local screenshots along the way:
 *   1) fallback-auth login
 *   2) Conductor home
 *   3) Commons (books)
 *   4) Home → My Projects → selected project and its controls → Home
 *
 * Isolated login/books/projects specs live under `isolated/` and only run with
 * `--project=isolated`.
 */
test.describe.configure({ mode: 'serial' });

test('conductor visual journey: login, books, then projects', async ({
  page,
}) => {
  await stabilizeAppShell(page);
  if (!captureCount(visualConfig)) throw new Error('No snapshots selected; enable at least one capture.');

  try {
    await loginWithFallbackAuth(page);
    if (enabled('books')) await commons(page);
    await projects(page);
  } catch (error) {
    console.error('conductor visual journey failed:', error);
    throw error;
  }
});
