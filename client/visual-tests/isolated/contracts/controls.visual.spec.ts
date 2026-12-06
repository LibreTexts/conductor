import { expect, test } from '@playwright/test';
import { control } from '../../utils/controls';

test('test ID survives wording changes, label survives a missing test ID', async ({ page }) => {
  await page.setContent('<button data-testid="edit">New wording</button>');
  const selectors = () => [page.getByTestId('edit'), page.getByRole('button', { name: 'Edit', exact: true })];
  await expect(await control('Edit', selectors())).toHaveText('New wording');
  await page.setContent('<button id="new-dom-id">Edit</button>');
  await expect(await control('Edit', selectors())).toHaveAttribute('id', 'new-dom-id');
});
test('equivalent selectors deduplicate, conflicting controls fail', async ({ page }) => {
  await page.setContent('<button data-testid="edit">Edit</button>');
  const selectors = () => [page.getByTestId('edit'), page.getByRole('button', { name: 'Edit', exact: true })];
  await expect(await control('Edit', selectors())).toHaveCount(1);
  await page.setContent('<button data-testid="edit">Rename</button><button>Edit</button>');
  await expect(control('Edit', selectors(), 100)).rejects.toThrow('unambiguous');
});
test('hidden duplicate is ignored; a disabled target is not replaced', async ({ page }) => {
  await page.setContent('<button hidden data-testid="edit">Edit</button><button disabled data-testid="edit">Edit</button>');
  await expect(await control('Edit', [page.getByTestId('edit')])).toBeDisabled();
});
test('missing and duplicated identifiers fail instead of choosing a random control', async ({ page }) => {
  await page.setContent('<button>Other action</button>');
  await expect(control('Edit', [page.getByTestId('edit')], 100)).rejects.toThrow('unambiguous');
  await page.setContent('<button data-testid="edit">A</button><button data-testid="edit">B</button>');
  await expect(control('Edit', [page.getByTestId('edit')], 100)).rejects.toThrow('unambiguous');
});
