import { expect, type Locator } from '@playwright/test';

/**
 * Only equivalent, deliberately scoped selectors belong here. A union deduplicates
 * the same DOM node; distinct matches are an error, never an arbitrary `.first()`.
 * Disabled controls remain selected so Playwright reports their real failure.
 */
export async function control(name: string, candidates: Locator[], timeout = 10_000): Promise<Locator> {
  if (!candidates.length) throw new Error(`No selectors configured for ${name}`);
  const matches = candidates.reduce((all, next) => all.or(next)).filter({ visible: true });
  await expect(matches, `Expected one unambiguous ${name}`).toHaveCount(1, { timeout });
  // Report fallback use, without hiding a changed test contract.
  for (let i = 0; i < candidates.length; i++) {
    const visible = candidates[i].filter({ visible: true });
    if (await visible.count() === 1) {
      if (i > 0) console.info(`[visual selector] ${name}: using fallback ${i}`);
      return visible;
    }
  }
  throw new Error(`${name} disappeared while resolving its selectors`);
}
