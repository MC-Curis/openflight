import { expect, test, type Page } from '@playwright/test';
import type { HistoryShot } from '../../src/utils/dispersion';
import type { Shot } from '../../src/types/shot';
import {
  gotoApp,
  KIOSK_VIEWPORTS,
  resetSession,
  setClub,
  simulateShot,
  waitForEvent,
  withControlSocket,
} from './helpers';

const CLUBS = ['driver', '3-wood', '5-wood', '4-iron', '5-iron', '6-iron', '7-iron', '8-iron', '9-iron', 'pw', 'sw'];

/** Five shots per club, one of them with no left/right reading. */
const SAVED_SHOTS: HistoryShot[] = CLUBS.flatMap((club, clubIndex) =>
  [-4, -1, 1, 5, null].map((direction, shotIndex) => ({
    timestamp: `2026-12-30T10:${String(clubIndex).padStart(2, '0')}:0${shotIndex}`,
    club,
    ball_speed_mph: 150 - clubIndex * 6,
    carry_yards: 250 - clubIndex * 14 + shotIndex * 6,
    direction_deg: direction,
  }))
);

async function openSpread(page: Page) {
  await gotoApp(page);
  await page.getByRole('button', { name: 'Close Select club' }).click();
  await page.getByRole('button', { name: 'Spread' }).click();
}

async function serveSavedShots(page: Page) {
  await page.route('**/api/shots/history*', (route) => route.fulfill({ json: { shots: SAVED_SHOTS } }));
}

test.beforeEach(async () => {
  await withControlSocket(async (socket) => {
    await resetSession(socket);
    await setClub(socket, 'driver');
  });
});

test('keeps saved shots after the session is cleared, and drops a deleted one', async ({ page }) => {
  // A fresh profile, because saved shots outlive the reset between tests.
  const timestamps = await withControlSocket(async (socket) => {
    const added = waitForEvent(socket, 'profiles');
    socket.emit('add_profile', { name: 'Saver' });
    await added;
    await setClub(socket, '7-iron');
    const shots = [];
    for (let i = 0; i < 3; i += 1) shots.push((await simulateShot(socket)) as { shot: Shot });
    return shots.map(({ shot }) => shot.timestamp);
  });

  await openSpread(page);
  const clubChip = page.getByRole('group', { name: 'Filter by club' }).getByRole('button', { name: /^7-IRON/ });
  await expect(clubChip).toHaveText('7-IRON (3)');

  await withControlSocket(async (socket) => {
    const deleted = waitForEvent(socket, 'session_state');
    socket.emit('delete_shot', { timestamp: timestamps[0] });
    await deleted;
  });
  await expect(clubChip).toHaveText('7-IRON (2)');

  await withControlSocket(async (socket) => {
    const cleared = waitForEvent(socket, 'session_cleared');
    socket.emit('clear_session', {});
    await cleared;
  });
  await page.reload();
  await page.getByRole('button', { name: 'Close Select club' }).click();
  await page.getByRole('button', { name: 'Spread' }).click();
  await expect(clubChip).toHaveText('7-IRON (2)');
});

for (const viewport of KIOSK_VIEWPORTS) {
  test.describe(`spread at ${viewport.width}×${viewport.height}`, () => {
    test.use({ hasTouch: true, viewport });

    test('fits the screen and opens a club and a shot by tap', async ({ page }) => {
      await serveSavedShots(page);
      // A shot puts the count badge on the Shots tab, the widest the footer gets.
      await withControlSocket(async (socket) => {
        await setClub(socket, 'lw');
        await simulateShot(socket);
      });
      await openSpread(page);

      const tabsOverflow = await page
        .locator('.panel-footer__tabs')
        .evaluate((node) => node.scrollWidth - node.clientWidth);
      expect(tabsOverflow).toBeLessThanOrEqual(0);

      await page.locator('.spread-panel__club').nth(1).tap();
      await expect(page.getByRole('button', { name: '3-WOOD (5)' })).toHaveAttribute('aria-pressed', 'true');

      const clipped = await page.locator('.spread-panel__numbers .metric-card').evaluateAll(
        (tiles) =>
          tiles.filter((tile) => {
            const box = tile.getBoundingClientRect();
            const value = tile.querySelector('.metric-card__value-row')!.getBoundingClientRect();
            return value.bottom > box.bottom || value.right > box.right;
          }).length
      );
      expect(clipped).toBe(0);
      await expect(page.locator('.spread-panel__strip')).toBeInViewport({ ratio: 1 });

      // A finger beside the dot still picks it.
      const dot = (await page.locator('.dispersion-map__dot').nth(3).boundingBox())!;
      await page.touchscreen.tap(dot.x + dot.width + 6, dot.y + dot.height / 2);
      await expect(page.getByRole('status')).toContainText('254 yds carry');
      await expect(page.getByRole('status')).toContainText('22 yds right');
    });
  });
}

test('scrolls the club maps by dragging without opening a club', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 480 });
  await serveSavedShots(page);
  await withControlSocket((socket) => setClub(socket, 'lw'));
  await openSpread(page);

  const maps = page.locator('.spread-panel__overview');
  const box = (await maps.boundingBox())!;
  await page.mouse.move(box.x + box.width - 60, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 12 });
  await page.mouse.up();

  await expect.poll(() => maps.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'All (55)' })).toHaveAttribute('aria-pressed', 'true');
});

test('says so when the saved shots cannot be loaded', async ({ page }) => {
  await page.route('**/api/shots/history*', (route) => route.fulfill({ status: 500 }));
  await openSpread(page);
  await expect(page.getByText('Could not load shots')).toBeVisible();
});
