import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

const uniq = (): string => Math.random().toString(36).slice(2, 8);

async function openAs(browser: Browser, user: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/');
  await page.getByRole('button', { name: `Continue as ${user}` }).click();
  await expect(page.getByTestId('user')).toHaveText(user);
  await expect(page.getByTestId('sync-label')).toHaveText('Up to date');
  return { context, page };
}

async function addTask(page: Page, title: string): Promise<void> {
  await page.getByLabel('New task').fill(title);
  await page.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByText(title, { exact: true })).toBeVisible();
}

const task = (page: Page, title: string) => page.getByTestId('task').filter({ hasText: title });

test('offline writes survive a reload and sync on reconnect', async ({ browser, browserName }) => {
  const { context, page } = await openAs(browser, 'alice');
  const id = uniq();
  await addTask(page, `online ${id}`);
  await expect(page.getByTestId('pending')).toHaveText('0');

  // The service worker must control the page before an offline reload can work.
  const swSupported = browserName === 'chromium';
  if (swSupported) await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

  await context.setOffline(true);
  await expect(page.getByTestId('sync-label')).toContainText('Offline');
  for (let i = 0; i < 3; i++) await addTask(page, `offline ${id} #${i}`);
  await task(page, `offline ${id} #0`).getByRole('checkbox').check();
  await task(page, `offline ${id} #1`).getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Edit title').fill(`offline ${id} #1 edited`);
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: `Delete offline ${id} #2` }).click();
  await expect(task(page, `offline ${id} #2`)).toHaveCount(0);
  // 3 creates + 1 update + 1 update + 1 delete; the delete cancels its unsent create locally or is
  // queued; either way something is pending.
  await expect(page.getByTestId('pending')).not.toHaveText('0');
  const pendingBefore = await page.getByTestId('pending').textContent();

  if (swSupported) {
    // Close-and-reopen while offline: the shell comes from the service worker, data from IndexedDB.
    await page.reload();
    await expect(page.getByTestId('user')).toHaveText('alice');
    await expect(page.getByTestId('sync-label')).toContainText('Offline');
    await expect(task(page, `offline ${id} #1 edited`)).toBeVisible();
    await expect(task(page, `offline ${id} #0`).getByRole('checkbox')).toBeChecked();
    await expect(page.getByTestId('pending')).toHaveText(pendingBefore!);
  }

  await context.setOffline(false);
  await expect(page.getByTestId('pending')).toHaveText('0');
  await expect(page.getByTestId('sync-label')).toHaveText('Up to date');

  // Another user on another device sees the synced result.
  const bob = await openAs(browser, 'bob');
  await expect(task(bob.page, `offline ${id} #1 edited`)).toBeVisible();
  await expect(task(bob.page, `offline ${id} #0`).getByRole('checkbox')).toBeChecked();
  await expect(task(bob.page, `online ${id}`)).toBeVisible();
  await expect(task(bob.page, `offline ${id} #2`)).toHaveCount(0);
  await bob.context.close();
  await context.close();
});

test('concurrent edits of the same field raise a conflict that the user resolves', async ({ browser }) => {
  const alice = await openAs(browser, 'alice');
  const bob = await openAs(browser, 'bob');
  const id = uniq();
  await addTask(alice.page, `shared ${id}`);
  await expect(alice.page.getByTestId('pending')).toHaveText('0');
  await bob.page.getByRole('button', { name: 'Sync now' }).click();
  await expect(task(bob.page, `shared ${id}`)).toBeVisible();

  // Alice edits offline; Bob edits the same title online and syncs first.
  await alice.context.setOffline(true);
  await task(alice.page, `shared ${id}`).getByRole('button', { name: 'Edit' }).click();
  await alice.page.getByLabel('Edit title').fill(`alice ${id}`);
  await alice.page.getByRole('button', { name: 'Save' }).click();

  await task(bob.page, `shared ${id}`).getByRole('button', { name: 'Edit' }).click();
  await bob.page.getByLabel('Edit title').fill(`bob ${id}`);
  await bob.page.getByRole('button', { name: 'Save' }).click();
  await expect(bob.page.getByTestId('pending')).toHaveText('0');

  // An independent field changed by Bob merges without a conflict.
  await task(bob.page, `bob ${id}`).getByRole('checkbox').check();
  await expect(bob.page.getByTestId('pending')).toHaveText('0');

  await alice.context.setOffline(false);
  const conflicts = alice.page.getByTestId('conflicts');
  await expect(conflicts).toBeVisible();
  await expect(conflicts).toContainText(`alice ${id}`);
  await expect(conflicts).toContainText(`bob ${id}`);
  await conflicts.getByRole('button', { name: 'Keep mine' }).click();
  await expect(conflicts).toHaveCount(0);
  await expect(alice.page.getByTestId('pending')).toHaveText('0');
  await expect(task(alice.page, `alice ${id}`).getByRole('checkbox')).toBeChecked();

  await bob.page.getByRole('button', { name: 'Sync now' }).click();
  await expect(task(bob.page, `alice ${id}`)).toBeVisible();
  await expect(task(bob.page, `alice ${id}`).getByRole('checkbox')).toBeChecked();
  await alice.context.close();
  await bob.context.close();
});

test('two tabs of the same app share local data and elect one syncing tab', async ({ browser }) => {
  const { context, page } = await openAs(browser, 'alice');
  const second = await context.newPage();
  await second.goto('/');
  await expect(second.getByTestId('user')).toHaveText('alice');
  const id = uniq();
  await context.setOffline(true);
  await addTask(page, `tab ${id}`);
  // Delivered through BroadcastChannel; no network involved.
  await expect(task(second, `tab ${id}`)).toBeVisible();
  await expect(second.getByTestId('pending')).not.toHaveText('0');
  await context.setOffline(false);
  await expect(page.getByTestId('pending')).toHaveText('0');
  await expect(second.getByTestId('pending')).toHaveText('0');
  await context.close();
});
