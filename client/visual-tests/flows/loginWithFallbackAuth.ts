import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { captureVisualSnapshot, usesRealBackend } from '../base';
import { control } from '../utils/controls';

/** Login is a prerequisite even when its snapshot is disabled. */
export async function loginWithFallbackAuth(page: Page): Promise<void> {
  const real = usesRealBackend();
  const email = real ? process.env.VISUAL_AUTH_EMAIL : 'visual-tests@example.com';
  const password = real ? process.env.VISUAL_AUTH_PASSWORD : 'visual-tests-password';
  if (!email || !password) throw new Error('Real-backend login requires VISUAL_AUTH_EMAIL and VISUAL_AUTH_PASSWORD.');
  await page.goto('/fallback-auth');
  const emailInput = await control('Login email', [page.getByTestId('login-email'), page.locator('#email'), page.getByLabel('Email', { exact: true })]);
  const passwordInput = await control('Login password', [page.getByTestId('login-password'), page.locator('#password'), page.getByLabel('Password', { exact: true })]);
  const submit = await control('Login submit', [page.getByTestId('login-submit'), page.locator('form button[type="submit"]'), page.getByRole('button', { name: 'Login', exact: true })]);
  await captureVisualSnapshot(page, 'Conductor fallback auth');
  await emailInput.fill(email);
  await passwordInput.fill(password);
  await submit.click();
  await expect(page).toHaveURL(/\/home/);
}
