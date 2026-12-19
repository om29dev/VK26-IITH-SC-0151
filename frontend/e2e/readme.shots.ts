import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

// Captures the dashboard walkthrough screenshots. Run with `npm run screenshots`.
const API = 'http://127.0.0.1:8010';
const OUT = resolve('../docs/screenshots');

// Six poles in a two-corridor mesh around Agarwal Marg, Pune (positions from OpenStreetMap)
const ROAD = [
  { lat: 18.521707, lng: 73.856176 },
  { lat: 18.521827, lng: 73.857398 },
  { lat: 18.521965, lng: 73.858621 },
  { lat: 18.522580, lng: 73.856550 },
  { lat: 18.522710, lng: 73.857720 },
  { lat: 18.522820, lng: 73.858910 }
];

const nav =(page: Page, name: string) =>
  page.getByRole('navigation').getByRole('link', { name, exact: true }).click();

const shoot = async (page: Page, name: string) => {
  // Let charts fill and map tiles arrive before the capture
  await page.waitForLoadState('networkidle', { timeout: 1_000 }).catch(() => undefined);
  await page.waitForTimeout(name === 'site-setup' || name === 'map' || name.startsWith('inspection') ? 1_800 : 750);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  // Full-length copies for reviewing whole pages, when asked for
  const full = process.env.SHOTS_FULL_DIR;
  if (full) await page.screenshot({ path: `${full}/${name}.png`, fullPage: true });
};

const scenario = async (page: Page, name: string) => {
  expect((await page.request.post(`${API}/test/scenario/${name}`)).ok()).toBeTruthy();
};

test('dashboard walkthrough screenshots', async ({ page, context }) => {
  mkdirSync(OUT, { recursive: true });
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: ROAD[1].lat, longitude: ROAD[1].lng });

  await page.goto('/');
  await nav(page, 'Settings');
  await page.getByRole('button', { name: 'Open site setup' }).click();
  await page.getByRole('spinbutton', { name: 'Devices to add' }).fill('6');
  await page.getByRole('button', { name: 'Add devices' }).click();
  for (const [number, x, y] of [
    [1, 460, 260],
    [2, 620, 260],
    [3, 780, 260],
    [4, 490, 380],
    [5, 650, 380],
    [6, 810, 380]
  ]) {
    await expect(page.getByRole('status').filter({ hasText: `Click the map to place node ${number}` })).toBeVisible();
    await page.locator('.leaflet-container').click({ position: { x, y } });
  }

  // Clicks only roughly place the nodes; set them exactly on the poles along the road
  const { nodes } = (await (await page.request.get(`${API}/api/nodes`)).json()) as { nodes: { uid: number; number: number }[] };
  const sensors = ['water_depth', 'voltage', 'tilt_switch', 'battery', 'dht11', 'mq2', 'mq7', 'mq135', 'mq136', 'pzem', 'imu'];
  for (const node of nodes) {
    const spot = ROAD[node.number - 1];
    expect((await page.request.patch(`${API}/api/nodes/${node.uid}`, { data: { ...spot, sensors } })).ok()).toBeTruthy();
  }
  await page.reload();
  // Site Setup keeps the operator's view, so fit all 6 mesh nodes into view
  await page.getByRole('button', { name: 'Fit all nodes in view' }).click();
  await shoot(page, 'site-setup');

  await page.goto('/');
  await expect(page.getByRole('status').filter({ hasText: 'Live System' })).toBeVisible();
  await scenario(page, 'showcase');
  await page.waitForTimeout(8_000);
  await shoot(page, 'dashboard');

  for (const [label, file] of [
    ['Fleet Nodes', 'fleet'],
    ['Live Map', 'map'],
    ['Node Comparison', 'compare'],
    ['Telemetry History', 'history'],
    ['Reports', 'reports'],
    ['Settings', 'settings']
  ] as const) {
    if (label === 'Live Map') {
      await page.goto('/map');
    } else {
      if (new URL(page.url()).pathname !== '/') await page.goto('/');
      await nav(page, label);
    }
    if (label === 'Telemetry History') await page.setViewportSize({ width: 2100, height: 900 });
    await shoot(page, file);
    if (label === 'Telemetry History') await page.setViewportSize({ width: 1440, height: 900 });
    if (label === 'Live Map') {
      // Clicking a pole flies into it and opens the 3D inspection view
      await page.locator('.nk-pole-icon').nth(1).click();
      await expect(page.getByLabel(/^3D inspection of /)).toBeVisible();
      // Zoom from the whole network onto this one pole
      const allNodes = page.getByRole('button', { name: 'All nodes', exact: true });
      if ((await allNodes.getAttribute('aria-pressed')) === 'true') await allNodes.click();
      await page.waitForTimeout(5_000);
      await shoot(page, 'inspection-3d');
      await page.getByRole('button', { name: 'Open box' }).click();
      await page.waitForTimeout(4_000);
      await shoot(page, 'inspection-3d-open');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(2_500);
      await page.keyboard.press('Escape');
    }
  }

  await page.goto('/');
  await scenario(page, 'fire');
  const fireAlarm = page.getByRole('alertdialog', { name: /FIRE AND COMBUSTION HAZARD/ });
  await expect(fireAlarm).toBeVisible();
  await shoot(page, 'fire-sos');
  await fireAlarm.getByRole('button', { name: 'Acknowledge & dismiss SOS' }).click();
  await expect(fireAlarm).toBeHidden();
  await scenario(page, 'normal');

  await page.goto('/');
  await scenario(page, 'electrocution');
  const alarm = page.getByRole('alertdialog');
  await expect(alarm).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(alarm).toBeHidden();
  await page.goto('/alerts');
  await expect(page.getByRole('heading', { level: 1, name: 'Alerts & Hazards' })).toBeVisible();
  await shoot(page, 'alerts');

  // A fallen pole: the SOS dialog, then the banner that stays across every page
  await scenario(page, 'normal');
  await page.goto('/');
  await scenario(page, 'pole_down');
  await expect.poll(async () => {
    const response = await page.request.get(`${API}/api/telemetry/recent?limit=30`);
    if (!response.ok()) return false;
    const { data } = (await response.json()) as {
      data?: Array<{
        node?: { id?: number };
        sensors?: { tilted?: { value?: boolean | null }; tilt_angle?: { value?: number | null } };
      }>;
    };
    return data?.some((packet) =>
      packet.node?.id === 2
      && (packet.sensors?.tilted?.value === true || (packet.sensors?.tilt_angle?.value ?? 0) >= 30)
    ) ?? false;
  }).toBe(true);
  await page.reload();
  await expect(alarm).toBeVisible();
  await shoot(page, 'pole-down');
  await page.keyboard.press('Escape');
  await expect(alarm).toBeHidden();
  await expect(page.getByText(/Pole Tilt Detected on Node/)).toBeVisible();
  await shoot(page, 'pole-down-banner');
});
