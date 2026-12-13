import { expect, test } from '@playwright/test';

test('hero interactive diagram, problem split, architecture, use cases, and devx tabs work', async ({
  page,
}) => {
  const errors: Error[] = [];
  page.on('pageerror', (err) => errors.push(err));

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Your app works offline.');

  // 1. Hero connectivity toggle & local queue
  await page.getByRole('button', { name: 'Drop Connectivity' }).click();
  await expect(page.getByText('Internet Unavailable · Local Writes Active')).toBeVisible();
  await page.getByRole('button', { name: '+ Write' }).first().click();
  await expect(page.getByText(/glowing packet/i).first()).toBeVisible();
  await page.getByRole('button', { name: 'Restore Connectivity' }).click();
  await expect(page.getByText('Network Available · Sync Paths Active')).toBeVisible();

  // 2. Problem split offline save
  const input = page.getByPlaceholder(/Type a field update/i);
  await input.fill('Bay 4 barcode scan: 18');
  await page.getByRole('button', { name: 'Save Record' }).click();
  await expect(page.getByText('Bay 4 barcode scan: 18')).toBeVisible();

  // 3. Interactive Architecture Online/Offline
  const arch = page.locator('#architecture');
  await arch.getByRole('button', { name: '+ Local Create' }).click();
  await expect(arch.getByText(/2 ops|1 ops/)).toBeVisible();
  await arch.getByRole('button', { name: 'Online', exact: true }).click();
  await expect(arch.getByText('Queue empty — converged')).toBeVisible();

  // 4. Use cases environment switcher
  const cases = page.locator('#use-cases');
  await cases.getByRole('button', { name: /Warehousing/i }).click();
  await expect(cases.getByRole('heading', { name: 'Warehousing', level: 4 })).toBeVisible();

  // 5. Developer experience tabs
  const devx = page.locator('#developer-experience');
  await devx.getByRole('button', { name: 'Python / Server' }).click();
  await expect(devx.getByText(/pip install offlinesync-server/)).toBeVisible();

  expect(errors).toEqual([]);
});

test('all screen sizes (320px to 1440px), mobile menu, and SEO artifacts work cleanly', async ({ page }) => {
  const viewports = [
    { width: 320, height: 640 },
    { width: 375, height: 812 },
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 1440, height: 900 },
  ];
  const routes = ['/', '/docs/', '/architecture/'];

  for (const vp of viewports) {
    await page.setViewportSize(vp);
    for (const route of routes) {
      await page.goto(route);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflow, `horizontal overflow at ${vp.width}px on ${route}`).toBe(false);
    }
  }

  // Mobile navigation drawer on small screens
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Toggle navigation menu' }).click();
  await expect(page.getByRole('link', { name: 'Protocol & Invariants' })).toBeVisible();

  const sitemapRes = await page.request.get('/sitemap.xml');
  expect(sitemapRes.status()).toBe(200);
  expect(await sitemapRes.text()).toContain('/docs/');

  const robotsRes = await page.request.get('/robots.txt');
  expect(robotsRes.status()).toBe(200);
  expect(await robotsRes.text()).toContain('Sitemap:');
});
