import { expect, test } from '@playwright/test';
import { stabilizeAppShell } from '../../base';
import { loginWithFallbackAuth } from '../../flows/loginWithFallbackAuth';
import { defaultVisualConfig } from '../../../../shared/visual-test-config';

test('superadmin selects captures, preserves fixtures, saves, runs, and restores', async ({ page }) => {
  await stabilizeAppShell(page);
  const defaults = defaultVisualConfig();
  let savedConfig: unknown;
  let runBody: unknown;
  const revisionID = '1234567890abcdef12345678';
  await page.route(/\/api\/v1\/visual-tests$/, route => route.request().method() === 'GET'
    ? route.fulfill({ json: { err: false, defaults, revisions: [], runner: { configured: true, refs: ['staging'] } } })
    : (() => {
      savedConfig = route.request().postDataJSON().config;
      return route.fulfill({ json: { err: false, revision: { _id: revisionID, config: savedConfig, author: 'visual', createdAt: '2026-12-05T12:00:00Z' } } });
    })());
  await page.route(/\/api\/v1\/visual-tests\/runs$/, route => {
    runBody = route.request().postDataJSON();
    return route.fulfill({ json: { err: false, runURL: 'https://github.com/LibreTexts/conductor/actions/runs/123' } });
  });
  await loginWithFallbackAuth(page);
  await page.goto('/controlpanel/visual-tests');
  await expect(page.getByRole('heading', { name: 'Visual Tests', exact: true })).toBeVisible();
  await expect(page.getByLabel('Project ID', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Export configuration' })).toHaveCount(0);
  await page.getByRole('switch', { name: 'Project detail', exact: true }).uncheck();
  await expect(page.getByRole('switch', { name: 'Edit Properties', exact: true })).toBeEnabled();
  await page.getByRole('switch', { name: 'Enable Projects', exact: true }).uncheck();
  await expect(page.getByRole('switch', { name: 'Edit Properties', exact: true })).toBeDisabled();
  await page.getByRole('switch', { name: 'Enable Projects', exact: true }).check();
  await page.getByRole('button', { name: 'Save selection' }).click();
  await expect(page.getByRole('status')).toContainText('Selection saved');
  const config = structuredClone(defaults);
  config.steps['projects.detail'].snapshot = false;
  expect(savedConfig).toEqual(config);
  await page.getByRole('button', { name: 'Run tests', exact: true }).click();
  await expect(page.getByRole('link', { name: 'View test run' })).toHaveAttribute('href', /actions\/runs\/123$/);
  expect(runBody).toEqual({ revisionID, ref: 'staging' });
  await page.getByRole('button', { name: 'Reset to defaults' }).click();
  await expect(page.getByRole('switch', { name: 'Project detail', exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'Saved selections (1)' }).click();
  await page.getByRole('button', { name: 'Restore 12345678' }).click();
  await expect(page.getByRole('switch', { name: 'Project detail', exact: true })).not.toBeChecked();
  await page.getByRole('button', { name: 'Saved selections (1)' }).click();
  await page.screenshot({ path: 'test-results/visual-test-editor.png', fullPage: true });
  await page.setViewportSize({ width: 375, height: 900 });
  await expect(page.getByRole('button', { name: 'Run tests', exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/visual-test-editor-mobile.png', fullPage: true });
  const overflow = await page.evaluate(() => [...document.querySelectorAll('body *')]
    .filter(element => element.getBoundingClientRect().right > window.innerWidth)
    .map(element => `${element.tagName}.${element.className}`).slice(0, 10));
  expect(await page.evaluate(() => document.documentElement.scrollWidth), overflow.join('\n')).toBeLessThanOrEqual(375);
});

test('ordinary instructor cannot render the editor or call its API', async ({ page }) => {
  await stabilizeAppShell(page);
  await page.route(/\/api\/v1\/user\/basicinfo$/, route => route.fulfill({ json: { err: false, user: { uuid: 'instructor', firstName: 'Visual', lastName: 'Instructor', email: 'visual@example.com', roles: [], verifiedInstructor: true } } }));
  let adminRequests = 0;
  page.on('request', request => { if (/\/api\/v1\/visual-tests/.test(request.url())) adminRequests++; });
  await loginWithFallbackAuth(page);
  await page.goto('/controlpanel/visual-tests');
  await expect(page).toHaveURL(/\/home$/);
  expect(adminRequests).toBe(0);
});

test('disconnected runner shows coverage without setup panels or run controls', async ({ page }) => {
  await stabilizeAppShell(page);
  await page.route(/\/api\/v1\/visual-tests$/, route => route.fulfill({ json: {
    err: false, defaults: defaultVisualConfig(), revisions: [], runner: { configured: false, refs: ['staging'] },
  } }));
  await loginWithFallbackAuth(page);
  await page.goto('/controlpanel/visual-tests');
  await expect(page.getByText('Running tests from this page is not connected yet.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run tests', exact: true })).toHaveCount(0);
  await expect(page.getByRole('combobox')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Test settings' })).toHaveCount(0);
  const books = page.getByRole('region', { name: 'Books flow' });
  await books.getByRole('button', { name: /Catalog → book details/ }).click();
  await expect(books.getByRole('switch', { name: 'Catalog', exact: true })).toBeHidden();
  await books.getByRole('button', { name: /Catalog → book details/ }).click();
  await expect(books.getByRole('switch', { name: 'Catalog', exact: true })).toBeChecked();
  await page.screenshot({ path: 'test-results/visual-test-editor-disconnected.png', fullPage: true });
});
