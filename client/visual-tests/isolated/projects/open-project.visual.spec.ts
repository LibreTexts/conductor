import { test } from '@playwright/test';
import { stabilizeAppShell } from '../../base';
import { loginWithFallbackAuth } from '../../flows/loginWithFallbackAuth';
import { projects } from '../../flows/projects/base';

test('projects: selected project and read-only controls', async ({ page }) => {
  await stabilizeAppShell(page);
  await loginWithFallbackAuth(page);
  await projects(page);
});
