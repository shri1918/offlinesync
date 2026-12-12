import { expect, test, type Browser, type Page } from '@playwright/test';

async function signIn(browser: Browser, user: 'ana' | 'ben' | 'cy') {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/login');
  await page.getByLabel('User').selectOption(user);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('sync-label')).toHaveText('All changes synced');
  return { context, page };
}

const row = (page: Page, name: string) => page.getByTestId('item').filter({ hasText: name });
const reportRow = (page: Page, name: string) =>
  page.getByTestId('report').getByRole('row').filter({ hasText: name });

test('device edits land in the app’s own table, app writes reach devices, teams stay isolated', async ({
  browser,
}) => {
  const ana = await signIn(browser, 'ana');
  // Rows that existed in the app's table before OfflineSync was added are synced down.
  await expect(row(ana.page, 'Pallet wrap').getByTestId('qty')).toHaveText('12');
  await expect(row(ana.page, 'Safety gloves (L)')).toBeVisible();
  await expect(row(ana.page, 'Label printer rolls')).toHaveCount(0); // South warehouse

  // Offline edits.
  await ana.context.setOffline(true);
  await expect(ana.page.getByTestId('sync-label')).toContainText('Offline');
  await ana.page.getByLabel('Item name').fill('Box cutter');
  await ana.page.getByLabel('Quantity').fill('2');
  await ana.page.getByRole('button', { name: 'Add item' }).click();
  await ana.page.getByRole('button', { name: 'Decrease Pallet wrap' }).click();
  await expect(row(ana.page, 'Pallet wrap').getByTestId('qty')).toHaveText('11');
  await ana.page.getByLabel('Counted Pallet wrap').check();
  await expect(ana.page.getByTestId('pending')).not.toHaveText('0');
  await ana.context.setOffline(false);
  await expect(ana.page.getByTestId('pending')).toHaveText('0');

  // The server-rendered report reads the app's table directly.
  const report = await ana.context.newPage();
  await report.goto('/report');
  await expect(reportRow(report, 'Box cutter')).toContainText('2');
  await expect(reportRow(report, 'Pallet wrap')).toContainText('11');
  await expect(reportRow(report, 'Pallet wrap')).toContainText('yes');
  await expect(reportRow(report, 'Pallet wrap')).toContainText('18.50'); // internal column, server only

  // An ordinary server-side write by the app (UPDATE … SET quantity = quantity + 10) reaches the device.
  await report.getByRole('button', { name: /Restock/ }).click();
  await expect(reportRow(report, 'Safety gloves (L)')).toContainText('13');
  await expect(reportRow(report, 'Box cutter')).toContainText('12');
  await ana.page.getByRole('button', { name: 'Sync now' }).click();
  await expect(row(ana.page, 'Safety gloves (L)').getByTestId('qty')).toHaveText('13');
  await expect(row(ana.page, 'Box cutter').getByTestId('qty')).toHaveText('12');

  // Another team never sees North's items, however it asks.
  const cy = await signIn(browser, 'cy');
  await expect(row(cy.page, 'Label printer rolls')).toBeVisible();
  await expect(row(cy.page, 'Box cutter')).toHaveCount(0);
  await expect(row(cy.page, 'Pallet wrap')).toHaveCount(0);
  await cy.context.close();
  await ana.context.close();
});

test('an offline edit that collides with a teammate’s edit is shown for resolution', async ({ browser }) => {
  const ana = await signIn(browser, 'ana');
  const ben = await signIn(browser, 'ben');
  const qty = async (page: Page) =>
    Number(await row(page, 'Safety gloves (L)').getByTestId('qty').textContent());
  const start = await qty(ana.page);
  expect(await qty(ben.page)).toBe(start);

  await ana.context.setOffline(true);
  await ana.page.getByRole('button', { name: 'Decrease Safety gloves (L)' }).click();
  await expect(row(ana.page, 'Safety gloves (L)').getByTestId('qty')).toHaveText(String(start - 1));

  await ben.page.getByRole('button', { name: 'Increase Safety gloves (L)' }).click();
  await ben.page.getByRole('button', { name: 'Increase Safety gloves (L)' }).click();
  await expect(ben.page.getByTestId('pending')).toHaveText('0');

  await ana.context.setOffline(false);
  const conflicts = ana.page.getByTestId('conflicts');
  await expect(conflicts).toContainText(`yours ${start - 1} / theirs ${start + 2}`);
  await conflicts.getByRole('button', { name: 'Keep theirs' }).click();
  await expect(conflicts).toHaveCount(0);
  await expect(row(ana.page, 'Safety gloves (L)').getByTestId('qty')).toHaveText(String(start + 2));
  await expect(ana.page.getByTestId('pending')).toHaveText('0');

  const report = await ana.context.newPage();
  await report.goto('/report');
  await expect(reportRow(report, 'Safety gloves (L)')).toContainText(String(start + 2));
  await ana.context.close();
  await ben.context.close();
});

test('the token endpoint needs an app session and scopes tokens to the user’s team', async ({
  browser,
  request,
}) => {
  const res = await request.get('/api/sync-token');
  expect(res.status()).toBe(401);
  const ana = await signIn(browser, 'ana');
  const token = (await (await ana.context.request.get('/api/sync-token')).json()) as { token: string };
  const claims = JSON.parse(Buffer.from(token.token.split('.')[1]!, 'base64url').toString()) as Record<
    string,
    unknown
  >;
  expect(claims['sub']).toBe('ana');
  expect(claims['offlinesync_scopes']).toEqual({ 'team:north': 'readwrite' });
  await ana.context.close();
});
