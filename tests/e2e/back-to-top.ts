import { expect, type Page } from '@playwright/test';

// Smaller feeds may never reach a full viewport of scrolling.
export async function backToTop(page: Page, mode: 'click' | 'keyboard' | 'restored' = 'click') {
  const button = page.getByRole('button', { name: '回到顶部', exact: true });
  const main = page.getByRole('main');
  const url = page.url();
  if (mode !== 'restored') {
    await expect(button).toBeHidden();
    await page.evaluate(() => window.scrollTo(0, location.pathname.startsWith('/pic/') ? 36 : 156));
  }
  await expect(button).toBeInViewport({ ratio: 1 });
  const area = (await button.boundingBox())!;
  if (page.viewportSize()!.width <= 680 && !new URL(url).pathname.startsWith('/pic/')) {
    const nav = await page.getByRole('navigation', { name: '主导航' }).boundingBox();
    expect(area.y + area.height).toBeLessThan(nav!.y);
  }
  expect(area.height).toBeGreaterThanOrEqual(44);
  if (mode === 'keyboard') {
    // A user may also press Home while the button has focus.
    await button.focus();
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(main).toBeFocused();
    await page.evaluate(() => window.scrollTo(0, location.pathname.startsWith('/pic/') ? 36 : 156));
    await button.press('Enter');
  } else if (await page.evaluate(() => navigator.maxTouchPoints > 0)) {
    await button.tap();
  } else {
    await button.click();
  }
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(button).toBeHidden();
  await expect(main).toBeFocused();
  await expect(page).toHaveURL(url);
}
