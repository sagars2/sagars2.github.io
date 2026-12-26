const { test, expect } = require('@playwright/test');

const PAGES = ['/', '/research.html', '/resume.html', '/class_projects.html', '/work_experience.html', '/music.html'];

// Test visits must not show up in the site's Google Analytics.
test.beforeEach(async ({ context }) => {
  await context.route(/googletagmanager\.com|google-analytics\.com/, (route) => route.abort());
});

function box(locator) {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, width: r.width, height: r.height, view: window.innerHeight };
  });
}

// Turns the mouse wheel until check() is true.
async function wheelUntil(page, check, message) {
  await expect.poll(async () => {
    if (await check()) { return true; }
    await page.mouse.wheel(0, 400);
    return false;
  }, { message, intervals: [150], timeout: 15000 }).toBe(true);
}

test('the page scrolls through the whole resume with the mouse over it', async ({ page }) => {
  const pdfLoaded = page.waitForResponse(/Sagar-Sachdev-Resume\.pdf/).catch(() => null);
  await page.goto('/resume.html');
  await Promise.race([pdfLoaded, page.waitForTimeout(3000)]);
  await page.waitForTimeout(1000); // let the PDF viewer take over the element

  const resume = page.locator('object[type="application/pdf"]');
  const size = await box(resume);
  expect.soft(size.height, 'a full US Letter page fits').toBeGreaterThanOrEqual(size.width * 11 / 8.5 - 2);

  await page.mouse.move(page.viewportSize().width / 2, page.viewportSize().height / 2);
  await wheelUntil(page, async () => {
    const now = await box(resume);
    return now.bottom <= now.view;
  }, 'the wheel reaches the bottom of the resume');

  const link = page.getByRole('link', { name: 'Open PDF' });
  expect((await page.request.get(await link.getAttribute('href'))).ok()).toBe(true);
});

// GitHub Pages lets browsers reuse files for 10 minutes, so after a deploy a new
// page could otherwise be shown with the previous stylesheet.
test('a deploy never pairs a new page with an old stylesheet', async ({ page }) => {
  await page.goto('/resume.html');
  await expect(page.locator('link[rel="stylesheet"][href*="main.css"]')).toHaveAttribute('href', /\?v=\d+$/);
  expect(await page.evaluate(() => window.TEXT_VARIABLES.paths.search_js)).toMatch(/\?v=\d+$/);
});

test('the resume is full size even without the stylesheet', async ({ page }) => {
  await page.route(/main\.css/, (route) => route.abort());
  await page.goto('/resume.html');
  const size = await box(page.locator('object[type="application/pdf"]'));
  expect(size.width).toBeGreaterThan(600);
  expect(size.height).toBeGreaterThanOrEqual(size.width * 11 / 8.5 - 2);
});

for (const start of ['/research.html', '/research']) {
  test(`scrolling past ${start} loads the next section`, async ({ page }) => {
    await page.goto(start);
    await page.mouse.move(page.viewportSize().width / 2, page.viewportSize().height / 2);
    await wheelUntil(page, () => new URL(page.url()).pathname === '/resume.html', 'the feed reaches the Resume section');
    await expect(page.locator('.navigation__item--active')).toHaveText('Resume');
    await expect(page).toHaveTitle(/^Resume/);
  });
}

test('the find shortcut opens search and a result jumps to the match', async ({ page }) => {
  await page.goto('/');
  const input = page.getByRole('textbox', { name: 'Search all pages' });
  // The shortcut is wired up once jQuery has arrived from its CDN.
  await page.waitForFunction(() => window.search && window.search.searchModal && window.search.onShow);
  await page.keyboard.press('ControlOrMeta+f');
  await expect(input).toBeFocused();

  await input.fill('ROS 2');
  const result = page.locator('.search-result__item a[href="/work_experience.html"]').first();
  await expect(result).toContainText('ROS 2');
  await result.click();

  await expect(page).toHaveURL(/\/work_experience\.html$/);
  await expect(page.locator('.js-article-content, .continuous-section').getByText(/ROS 1 to ROS 2/).first()).toBeInViewport();
});

test('every menu link opens its page without errors', async ({ page, baseURL }) => {
  const problems = [];
  page.on('pageerror', (error) => problems.push(`script error: ${error.message}`));
  page.on('response', (res) => {
    if (res.url().startsWith(baseURL) && res.status() >= 400) { problems.push(`${res.status()} ${res.url()}`); }
  });

  await page.goto('/');
  const links = await page.locator('.navigation__item a').evaluateAll((all) => all.map((a) => a.getAttribute('href')));
  expect(links).toEqual(PAGES);

  for (const href of links) {
    await page.goto('/404.html'); // outside the scrolling feed, so each click is a real page load
    await page.locator(`.navigation__item a[href="${href}"]`).click();
    await expect(page).toHaveURL(baseURL + href);
    await expect(page.locator('.js-article-content h1').first()).toBeVisible();
  }
  expect(problems).toEqual([]);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const path of PAGES) {
    test(`${path} fits without sideways scrolling`, async ({ page }) => {
      await page.goto(path);
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width).toBeLessThanOrEqual(390);
    });
  }
});
