import { type Page, expect, test } from '@playwright/test';

// A demo has no unit tests: these check what its text promises, on the page the reader sees.

let errors: string[];

test.beforeEach(({ page }) => {
  errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
});

test.afterEach(() => expect(errors).toEqual([]));

/** Opens a pre-rendered page and waits for its hydration: Angular then drops the `jsaction` attributes. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator('[jsaction]')).toHaveCount(0);
}

test('every page of the menu opens, its code fitting its block', async ({ page }) => {
  await open(page, '/');
  const links = page.locator('#site-nav li a[href^="/"]');
  await expect(links).not.toHaveCount(0);
  const paths = await links.evaluateAll((all) => all.map((link) => link.getAttribute('href')!));

  for (const path of paths) {
    await open(page, path);
    await expect(page.locator(`#site-nav a[href="${path}"]`)).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.locator('main section').first()).toBeVisible();
    const cut = await page
      .locator('main pre')
      .evaluateAll((all) => all.filter((pre) => pre.scrollWidth > pre.clientWidth).length);
    expect(cut, `code blocks cut on ${path}`).toBe(0);
  }
});

test('Without mutation(): only mutation() shows every delete in flight', async ({ page }) => {
  for (const { path, first } of [
    { path: '/', first: 'Deleting…' },
    { path: '/manual', first: 'Delete' },
  ]) {
    await open(page, path);
    const buttons = page.locator('main ul button');
    await buttons.nth(0).click();
    await buttons.nth(1).click();
    await expect(buttons).toHaveText([first, 'Deleting…']);
  }
});

test('Optimistic update: a refused name comes back', async ({ page }) => {
  await open(page, '/optimistic');
  const name = page.getByRole('textbox', { name: 'Name' }).first();
  await expect(name).toHaveValue('Ada Lovelace');

  await name.fill('');
  await name.blur();

  await expect(page.getByRole('alert')).toHaveText('Name must not be empty');
  await expect(name).toHaveValue('Ada Lovelace');
});

test('Autosave: the versions typed during a save are skipped', async ({ page }) => {
  await open(page, '/autosave');
  await page.getByRole('textbox', { name: 'Doc A' }).pressSequentially('hello', { delay: 30 });

  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expect(page.getByText(/PUT .* received/)).toHaveCount(2);
  await expect(page.getByText(/PUT .*"hello" done/)).toBeVisible();
});

test('Autosave: maxWait saves while the typing never pauses', async ({ page }) => {
  await open(page, '/autosave');
  await page.getByLabel('Debounce').selectOption('1000');
  await page
    .getByRole('textbox', { name: 'Doc A' })
    .pressSequentially('abcdefghijklmnopqrst', { delay: 200 });

  // Less than the debounce: without maxWait, the first save would still be waiting for its pause.
  await expect(page.getByText(/PUT .* received/).first()).toBeVisible({ timeout: 500 });
});

test('Autosave: editing a document keeps the waiting save of the other', async ({ page }) => {
  await open(page, '/autosave');
  await page.getByRole('textbox', { name: 'Doc A' }).pressSequentially('hi', { delay: 30 });
  await page.getByRole('textbox', { name: 'Doc B' }).pressSequentially('yo', { delay: 30 });

  await expect(page.getByText('PUT /docs/A "hi" done')).toBeVisible();
  await expect(page.getByText('PUT /docs/B "yo" done')).toBeVisible();
});

test('Form submit: a double click charges once with drop, twice without', async ({ page }) => {
  await open(page, '/form-submit');
  const demo = page.locator('app-pay-demo');
  await demo.getByRole('button', { name: 'Pay' }).dblclick();

  await expect(demo.locator('dd')).toHaveText(['2', '2', '1']);
});

test('Rename, then delete: a shared queue keeps the rename first', async ({ page }) => {
  await open(page, '/rename-then-delete');
  await page.getByRole('textbox', { name: 'Title' }).fill('Buy tea');
  await page.getByRole('button', { name: 'Delete' }).click();

  const [parallel, queued] = [page.locator('.state').nth(0), page.locator('.state').nth(1)];
  await expect(parallel.locator('dd').first()).toHaveText('error 404: todo not found');
  await expect(queued.locator('dd')).toHaveText(['success', 'success', 'deleted']);
});

test('Late writes: the timed out save lands last, and only If-Match refuses it', async ({
  page,
}) => {
  await open(page, '/late-writes');
  await page.getByRole('button', { name: 'Save twice' }).click();

  const card = (name: string) =>
    page.locator('.compare > section').filter({ has: page.getByRole('heading', { name }) });
  await expect(card('Queue alone').getByText('"edit 1" written')).toBeVisible();
  await expect(card('Queue alone').getByRole('alert')).toContainText('"edit 2" is lost');
  await expect(card('Queue and If-Match').getByText('"edit 1" refused: 412')).toBeVisible();
  await expect(card('Queue and If-Match').getByRole('alert')).toHaveCount(0);
});

test('Leaving a page: the guard asks while a save is pending', async ({ page }) => {
  await open(page, '/leaving-a-page');
  await page.getByRole('textbox', { name: 'Invoice note' }).pressSequentially('abc');

  const asked = page.waitForEvent('dialog').then((dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Leave' }).click();
  await asked;

  await expect(page).toHaveURL('/leaving-a-page');
});

test('a swap waits for the save on either document', async ({ page }) => {
  await open(page, '/save-per-document');
  await page.getByRole('button', { name: 'Save A', exact: true }).click();
  await page.getByRole('button', { name: 'Swap A and B' }).click();
  await expect(page.getByText('A: draft · B: edit 1')).toBeVisible();
});

test('two profile edits produce a single PATCH carrying both fields', async ({ page }) => {
  await open(page, '/autosave');
  await page.getByRole('button', { name: 'Edit name and city' }).click();
  await expect(page.getByText('PATCH /profile {"name":"Ada","city":"London"} done')).toBeVisible();
  await expect(page.getByText(/PATCH .* received/)).toHaveCount(1);
});

test('drain captures the first save while another save follows', async ({ page }) => {
  await open(page, '/save-per-document');
  await page.getByRole('button', { name: 'Save A twice with drain' }).click();
  await expect(page.getByText('A when drain resolved: edit 1')).toBeVisible();
  await expect(page.getByText('A: edit 2 · B: draft')).toBeVisible();
});
