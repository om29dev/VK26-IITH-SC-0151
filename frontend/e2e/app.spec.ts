import { expect, test as base, type Page } from '@playwright/test';

const API = 'http://127.0.0.1:8000';
const BLANK_TILE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN8/+9jPQAI4wNFD3bIGwAAAABJRU5ErkJggg==',
  'base64'
);

// Every test fails on a browser error. Map tiles are answered locally so no run depends on the internet.
const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.fulfill({ contentType: 'image/png', body: BLANK_TILE }));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true }
  ]
});

const navLink = (page: Page, name: string) => page.getByRole('navigation').getByRole('link', { name: new RegExp(`^${name}`) });
const nav = (page: Page, name: string) => navLink(page, name).click();

/** What the fake boards report. The route exists only on the test server. */
const scenario = async (page: Page, name: string) => {
  const response = await page.request.post(`${API}/test/scenario/${name}`);
  expect(response.ok()).toBeTruthy();
};

const layout = async (page: Page): Promise<{ nodes: { number: number; placed: boolean; lat: number | null }[] }> =>
  (await page.request.get(`${API}/api/nodes`)).json();

const openAlerts = async (page: Page): Promise<{ id: number; status: string; assigned_to: string | null }[]> => {
  const body = await (await page.request.get(`${API}/api/alerts?limit=250`)).json();
  return body.alerts.filter((a: { status: string }) => a.status !== 'RESOLVED');
};

type Reading = { sensors: { voltage: { value: number | null }; water_depth: { value: number | null } } };

/** True once the newest reading of every node is back under the alarm limits. Filtering makes this take a few ticks. */
const calm = async (page: Page): Promise<boolean> => {
  const body = await (await page.request.get(`${API}/api/telemetry/recent?limit=3`)).json();
  return body.data.every((r: Reading) => (r.sensors.voltage.value ?? 0) <= 5 && (r.sensors.water_depth.value ?? 0) <= 15);
};

const openLiveDashboard = async (page: Page) => {
  await page.goto('/');
  await expect(page.getByRole('status').filter({ hasText: 'Live System' })).toBeVisible();
};

/** Waits for the alarm a hazard raises, then silences it so the page can be used. */
const silenceAlarm = async (page: Page) => {
  const alarm = page.getByRole('alertdialog');
  await expect(alarm).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(alarm).toBeHidden();
};

test.afterEach(async ({ page }) => {
  await scenario(page, 'normal');
});

test('a new site is sized and placed on the map by hand', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 45, longitude: 90 });
  await page.goto('/');
  expect((await layout(page)).nodes).toEqual([]);

  await nav(page, 'Settings');
  await page.getByRole('button', { name: 'Open site setup' }).click();
  await page.getByRole('spinbutton', { name: 'Devices to add' }).fill('3');
  await page.getByRole('button', { name: 'Add devices' }).click();
  // With nothing placed the map opens where the browser says it is
  await expect(page.locator('.leaflet-control-scale-line')).toHaveText(/ m$/);

  for (const [number, x] of [[1, 200], [2, 320], [3, 440]]) {
    await expect(page.getByRole('status').filter({ hasText: `Click the map to place node ${number}` })).toBeVisible();
    await page.locator('.leaflet-container').click({ position: { x, y: 150 } });
  }
  await expect.poll(async () => (await layout(page)).nodes.filter((n) => n.placed).length).toBe(3);
  for (const node of (await layout(page)).nodes) expect(node.lat).toBeCloseTo(45, 1);

  // A node added on its own is selected, ready to be placed
  await page.getByRole('button', { name: 'Add node' }).click();
  await expect(page.getByRole('form', { name: 'Edit node 4' })).toBeVisible();
  await page.locator('.leaflet-container').click({ position: { x: 560, y: 150 } });
  await expect.poll(async () => (await layout(page)).nodes.filter((n) => n.placed).length).toBe(4);
  // Wait for the form to settle on the saved node before asking it to delete
  await expect(page.getByRole('button', { name: 'Take off map' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Yes, delete node 4' }).click();
  await expect.poll(async () => (await layout(page)).nodes.length).toBe(3);
});

/** Every page by its own address. The fixture above fails the run on any console or page error. */
const PAGES: { path: string; ready: (page: Page) => ReturnType<Page['getByRole']> }[] = [
  { path: '/', ready: (page) => page.getByRole('heading', { level: 1, name: 'Dashboard' }) },
  { path: '/fleet', ready: (page) => page.getByRole('heading', { level: 1, name: 'Fleet Nodes' }) },
  { path: '/map', ready: (page) => page.getByRole('button', { name: 'Back to Dashboard' }) },
  { path: '/compare', ready: (page) => page.getByRole('heading', { level: 1, name: 'Node Comparison' }) },
  { path: '/alerts', ready: (page) => page.getByRole('heading', { level: 1, name: 'Alerts & Hazards' }) },
  { path: '/history', ready: (page) => page.getByRole('heading', { level: 1, name: 'Telemetry History' }) },
  { path: '/reports', ready: (page) => page.getByRole('heading', { level: 1, name: 'Reports & Audits' }) },
  { path: '/setup', ready: (page) => page.getByRole('button', { name: 'Back to Settings' }) },
  { path: '/settings', ready: (page) => page.getByRole('heading', { level: 1, name: 'Settings' }) }
];

test('smoke: every page opens by its address and survives a reload', async ({ page }) => {
  await openLiveDashboard(page);
  for (const { path, ready } of PAGES) {
    await page.goto(path);
    await expect(ready(page)).toBeVisible();
    await page.reload();
    await expect(ready(page)).toBeVisible();
  }
  await page.goto('/no-such-page');
  await expect(page).toHaveURL(/\/$/);
});

test('every page opens with live readings', async ({ page }) => {
  await openLiveDashboard(page);

  const pages = ['Fleet Nodes', 'Node Comparison', 'Alerts', 'Telemetry History', 'Reports', 'Settings', 'Dashboard'];
  for (const name of pages) {
    await nav(page, name);
    await expect(navLink(page, name)).toHaveAttribute('aria-current', 'page');
  }
  await page.goBack();
  await expect(navLink(page, 'Settings')).toHaveAttribute('aria-current', 'page');
  await page.goForward();
  await expect(navLink(page, 'Dashboard')).toHaveAttribute('aria-current', 'page');

  await page.getByRole('button', { name: 'Open the full map' }).click();
  await expect(page.getByRole('navigation')).toBeHidden();
  await page.getByRole('button', { name: 'Back to Dashboard' }).click();

  await nav(page, 'Telemetry History');
  await page.getByRole('button', { name: 'View JSON' }).first().click();
  await expect(page.locator('pre')).toContainText('"schema_version": 1');
});

test('a hazard raises an alert that an operator resolves', async ({ page }) => {
  await openLiveDashboard(page);
  await scenario(page, 'electrocution');
  // Live voltage and high water each raise an alert. Resolve once both are in.
  await expect.poll(async () => (await openAlerts(page)).length).toBeGreaterThanOrEqual(2);
  await silenceAlarm(page);

  await nav(page, 'Alerts');
  await expect(page).toHaveURL(/\/alerts$/);
  await scenario(page, 'normal');
  // Resolving while the hazard is still being read would rightly raise it again
  await expect.poll(() => calm(page), { timeout: 45_000 }).toBe(true);
  await page.getByTitle('Select all open alerts on this page').check();
  await page.getByRole('button', { name: /Resolve selected/ }).click();
  await expect.poll(async () => (await openAlerts(page)).length).toBe(0);
});

test('the assistant proposes a change and waits for Confirm', async ({ page }) => {
  await openLiveDashboard(page);
  await scenario(page, 'pole_down');
  // This flow verifies assignment, not the number of alerts the scenario produces.
  await expect.poll(async () => (await openAlerts(page)).length).toBeGreaterThan(0);
  await silenceAlarm(page);
  const [alert] = await openAlerts(page);

  await page.getByRole('button', { name: 'Open the assistant' }).click();
  const panel = page.getByRole('complementary', { name: 'Assistant' });
  await panel.getByRole('textbox', { name: 'Message' }).fill(`assign alert ${alert.id} to Field Crew A`);
  await panel.getByRole('button', { name: 'Send' }).click();
  const confirm = panel.getByRole('button', { name: 'Confirm' });
  await expect(confirm).toBeVisible();
  expect((await openAlerts(page)).find((a) => a.id === alert.id)?.assigned_to).toBeFalsy();

  await confirm.click();
  await expect(panel.getByText('Done')).toBeVisible();
  await expect.poll(async () => (await openAlerts(page)).find((a) => a.id === alert.id)?.assigned_to).toBe('Field Crew A');
});
