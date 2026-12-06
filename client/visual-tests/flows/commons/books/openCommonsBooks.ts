import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { captureVisualSnapshot } from '../../../base';
import { visualConfig, enabled } from '../../../config';
import { control } from '../../../utils/controls';
import { goToPage, wait5s } from '../../../utils';

/** Positions are explicit test data; the resulting book URL identifies the selected card. */
export async function openCommonsBooks(page: Page): Promise<void> {
  if (!enabled('books.catalog') && !enabled('books.detail')) return;
  for (const position of visualConfig.bookPositions) {
    await goToPage(page, '/', wait5s);
    const book = page.locator('a[href^="/book/"]').nth(position - 1);
    await expect(book).toBeVisible({ timeout: 30_000 });
    await captureVisualSnapshot(page, `Commons catalog before book ${position}`);
    if (enabled('books.detail')) {
      const href = await book.getAttribute('href');
      if (!href || !/^\/book\/[a-zA-Z0-9_-]+$/.test(href)) throw new Error('Invalid book link in the catalog');
      await (await control('Selected catalog book', [page.locator(`a[href="${href}"]`)])).click();
      await expect(page).toHaveURL(new RegExp(`${href}$`));
      await wait5s(page);
      await captureVisualSnapshot(page, `Commons after opening book ${position}`);
    }
  }
  await page.goto('/home');
}
