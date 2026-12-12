import { expect, test, type Page } from '@playwright/test';
import {
  createMemoryDatabase,
  createOfflineSync,
  defineSchema,
  entity,
  httpTransport,
  memoryAdapter,
} from '@offline-sync/core';
import { PASSWORD } from '../playwright.config';

const SERVER = process.env['OFFLINESYNC_SERVER_URL']!;
const SCOPE = `e2e:dash-${Math.random().toString(36).slice(2, 8)}`;
// `notes` is not configured on the server's dev project, so its operations are rejected.
const schema = defineSchema({
  version: 1,
  entities: { tasks: entity<{ title: string; done?: boolean }>(), notes: entity<{ body: string }>() },
});

function device(user: string) {
  return createOfflineSync({
    schema,
    storage: memoryAdapter({ database: createMemoryDatabase() }),
    transport: httpTransport({ url: SERVER, project: 'dev', getAuthToken: () => user }),
    scopes: [SCOPE],
    options: { intervalMs: 0 },
  });
}

const alice = device('alice');
const bob = device('bob');
let taskId = '';

test.beforeAll(async () => {
  await Promise.all([alice.start(), bob.start()]);
  taskId = (await alice.collection('tasks').create({ title: 'Inventory count' })).id;
  await alice.collection('notes').create({ body: 'refused by the server' });
  await alice.syncNow();
  await bob.syncNow();
  await alice.collection('tasks').update(taskId, { title: 'Inventory count (Alice)' });
  await alice.syncNow();
  await bob.collection('tasks').update(taskId, { title: 'Inventory count (Bob)' });
  const r = await bob.syncNow();
  expect(r.conflicts).toBe(1);
});

test.afterAll(async () => {
  await Promise.all([alice.stop(), bob.stop()]);
});

async function signIn(page: Page) {
  await page.goto('/projects/dev');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

test('sign-in is required and wrong passwords are refused', async ({ page }) => {
  await page.goto('/projects/dev/devices');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('form').getByRole('alert')).toHaveText('Wrong password.');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/projects\/dev$/);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/projects/dev');
  await expect(page).toHaveURL(/\/login$/);
});

test('overview shows activity, problems and charts with a table view', async ({ page }) => {
  await signIn(page);
  const summary = page.getByRole('region', { name: 'Summary' });
  await expect(summary.getByRole('link', { name: /Open conflicts: [1-9]/ })).toBeVisible();
  await expect(summary.getByRole('link', { name: /Rejected in 24 h: [1-9]/ })).toBeVisible();
  const ops = page.getByRole('figure', { name: 'Operations per hour' });
  await expect(ops.getByRole('img')).toBeVisible();
  await ops.getByRole('button', { name: 'Show table' }).click();
  await expect(ops.getByRole('table')).toBeVisible();
  await expect(page.getByText('UNKNOWN_ENTITY').first()).toBeVisible();
});

test('rejected operations are listed with their error', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Operations' }).click();
  await page.getByRole('link', { name: 'Rejected', exact: true }).click();
  const row = page.getByTestId('operation-row').filter({ hasText: SCOPE }).first();
  await expect(row).toContainText('notes');
  await expect(row).toContainText('UNKNOWN_ENTITY');
});

test('a conflict shows both versions and can be dismissed, which is audited', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Conflicts' }).click();
  const row = page.getByTestId('conflict-row').filter({ hasText: taskId.slice(-8) });
  await expect(row).toContainText('title');
  // The dev project keeps admin_show_record_values off: operators see that there is a conflict, not the data.
  await expect(row).toContainText('hidden');
  await expect(row).not.toContainText('Inventory count (Bob)');
  await row.getByRole('button', { name: 'Dismiss' }).click();
  await row.getByRole('button', { name: 'Confirm dismiss' }).click();
  await expect(row).toHaveCount(0); // the page refreshes; the conflict left the open list
  await page.reload();
  await expect(page.getByTestId('conflict-row').filter({ hasText: taskId.slice(-8) })).toHaveCount(0);
  await page.getByRole('link', { name: 'Resolved', exact: true }).click();
  await expect(page.getByTestId('conflict-row').filter({ hasText: taskId.slice(-8) })).toContainText(
    'admin:',
  );
  await page.getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByTestId('audit-row').filter({ hasText: 'conflict.dismiss' }).first()).toBeVisible();
});

test('revoking a device stops its sync until it is reactivated', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Devices' }).click();
  const row = page.getByTestId('device-row').filter({ hasText: alice.deviceId });
  await expect(row).toContainText('alice');
  await row.getByRole('button', { name: 'Revoke' }).click();
  await row.getByRole('button', { name: 'Confirm revoke' }).click();
  await expect(row.getByRole('status')).toHaveText('Revoked');

  await alice.collection('tasks').create({ title: 'while revoked' });
  const refused = await alice.syncNow();
  expect(refused.ok).toBe(false);
  expect(alice.status.get().blockedReason).toBe('forbidden');

  await page.reload();
  const again = page.getByTestId('device-row').filter({ hasText: alice.deviceId });
  await expect(again).toContainText('revoked');
  await again.getByRole('button', { name: 'Reactivate' }).click();
  await again.getByRole('button', { name: 'Confirm reactivate' }).click();
  await expect(again.getByRole('status')).toHaveText('Reactivated');
  const ok = await alice.syncNow();
  expect(ok.ok).toBe(true);
  expect(alice.status.get().pendingCount).toBe(0); // the create made while revoked is synced now
  expect(alice.status.get().failedCount).toBe(1); // the rejected `notes` create stays failed
});

test('entities, configuration, other projects and server health', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Entities' }).click();
  await expect(page.getByTestId('entity-row').filter({ hasText: 'tasks' })).toContainText(
    'OfflineSync record store',
  );
  await page.getByRole('link', { name: 'Configuration' }).click();
  await expect(page.getByTestId('config')).toContainText('dev');
  await page.getByLabel('Project').selectOption('mapped');
  await expect(page).toHaveURL(/\/projects\/mapped$/);
  await page.getByRole('link', { name: 'Entities' }).click();
  await expect(page.getByTestId('entity-row').filter({ hasText: 'tasks' })).toContainText('public.e2e_tasks');
  await page.getByRole('link', { name: 'Server health' }).click();
  const health = page.getByTestId('health');
  await expect(health).toContainText('Process (/healthz)');
  await expect(health.getByText('ok')).toHaveCount(2);
});

test('the overview fits a phone screen without horizontal scrolling', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await signIn(page);
  await expect(page.getByRole('figure', { name: 'Operations per hour' }).getByRole('img')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await ctx.close();
});
