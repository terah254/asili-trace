import { expect, test, type Page, type Request } from '@playwright/test';

// The signed-in dashboard (SPEC section 7.11). Playwright answers in place of this site's /api,
// so these tests check the pages, not the API. Every record is made up.

const ORG = '01939c5e-7a00-7000-8000-0000000000c0';
const manager = {
  id: '01939c5e-7a00-7000-8000-0000000000e0',
  name: 'Synthetic Manager',
  role: 'coop_manager',
  organisation: {
    id: ORG,
    type: 'cooperative',
    name: 'Synthetic Farmers Cooperative',
    county: 'Nyeri',
  },
};

type Answer =
  { status?: number; json?: unknown } | ((request: Request) => { status?: number; json?: unknown });

/** Answers /api requests by path and method, and records the ones that change something. */
async function serve(page: Page, answers: Record<string, Answer>) {
  const sent: { path: string; method: string; body: unknown; header: string | null }[] = [];
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = `${url.pathname.replace(/^\/api\//, '')}${url.search}`;
    const key = `${request.method()} ${path}`;
    if (request.method() !== 'GET') {
      sent.push({
        path,
        method: request.method(),
        body: request.postDataJSON() as unknown,
        header: request.headers()['x-asili-request'] ?? null,
      });
    }
    const answer =
      answers[key] ?? answers[`${request.method()} ${url.pathname.replace(/^\/api\//, '')}`];
    const value = typeof answer === 'function' ? answer(request) : answer;
    await route.fulfill(
      value
        ? { status: value.status ?? 200, json: value.json ?? {} }
        : { status: 404, json: { error: { code: 'not_found', message: 'Not found' } } },
    );
  });
  return sent;
}

const signedIn = {
  'GET me': { json: manager },
  'GET anchoring/status': {
    json: {
      enabled: true,
      network: 'testnet',
      unanchoredEvents: { count: 2, oldestAt: null },
      batches: { confirmed: 5 },
      alerts: [],
    },
  },
  'GET flags': { json: { items: [] } },
};

test('signs in, then shows the pages a manager can use', async ({ page }) => {
  const sent = await serve(page, { 'POST session': { json: { ok: true } }, ...signedIn });
  await page.goto('/login');
  await page.getByLabel('Email address').fill('manager@example.test');
  await page.getByLabel('Password').fill('synthetic password');
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  expect(sent[0]).toEqual({
    path: 'session',
    method: 'POST',
    body: { email: 'manager@example.test', password: 'synthetic password' },
    header: '1',
  });
  const nav = page.getByRole('navigation', { name: 'Dashboard' });
  for (const label of ['Deliveries', 'Lots', 'Flags', 'Payments', 'Metrics']) {
    await expect(nav.getByRole('link', { name: label, exact: true })).toBeVisible();
  }
  await expect(page.getByText('5 batches confirmed, 2 records waiting for a batch.')).toBeVisible();
});

test('sends someone who isn’t signed in to the sign-in page', async ({ page }) => {
  await serve(page, { 'GET me': { status: 401, json: { error: { code: 'unauthenticated' } } } });
  await page.goto('/dashboard/metrics');
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard%2Fmetrics$/);
});

test('shows the metrics from the API, with a CSV download', async ({ page }) => {
  await serve(page, {
    ...signedIn,
    'GET metrics': {
      json: {
        scope: { organisationId: ORG },
        generatedAt: '2026-12-09T09:00:00.000Z',
        farmersWithConsent: 412,
        kgByCrop: { coffee: '18250.500', macadamia: '0.000' },
        verifyPageViews: { total: 37 },
      },
    },
  });
  await page.goto('/dashboard/metrics');
  await expect(page.locator('[data-metric="farmersWithConsent"]')).toHaveText('412');
  await expect(page.locator('[data-metric="kgByCrop.coffee"]')).toHaveText('18250.500');
  await expect(page.locator('[data-metric="verifyPageViews.total"]')).toHaveText('37');
  await expect(page.getByRole('link', { name: 'Download as CSV' })).toHaveAttribute(
    'href',
    '/api/metrics.csv',
  );
});

test('explains a flag with a written reason', async ({ page }) => {
  const flag = {
    id: '01939c5e-7a00-7000-8000-0000000000f1',
    entityType: 'lot',
    entityId: '01939c5e-7a00-7000-8000-0000000000f2',
    rule: 'mass_balance',
    severity: 'high',
    message: 'More came out than went in.',
    status: 'open',
    explanation: null,
    createdAt: '2026-12-09T06:00:00.000Z',
  };
  const sent = await serve(page, {
    ...signedIn,
    'GET flags?status=open&limit=100': { json: { items: [flag] } },
    [`POST flags/${flag.id}/explain`]: { json: { ...flag, status: 'explained' } },
  });
  await page.goto('/dashboard/flags');
  page.once('dialog', (dialog) => void dialog.accept('Weighed again on site'));
  await page.getByRole('button', { name: 'Explain' }).click();
  await expect(page.getByText('Flag explained.')).toBeVisible();
  expect(sent).toEqual([
    {
      path: `flags/${flag.id}/explain`,
      method: 'POST',
      body: { explanation: 'Weighed again on site' },
      header: '1',
    },
  ]);
});

test('checks an M-Pesa statement before importing it', async ({ page }) => {
  const rows = [
    { line: 4, outcome: 'recorded', amountKesCents: 200000, deliveries: 2 },
    { line: 5, outcome: 'skipped', reason: 'No full phone number in Other Party Info' },
  ];
  const sent = await serve(page, {
    ...signedIn,
    'GET payments?order=desc&limit=100': { json: { items: [] } },
    'POST payments/import': (request) => {
      const preview = (request.postDataJSON() as { preview?: boolean }).preview === true;
      return { json: { preview, recorded: 1, alreadyRecorded: 0, skipped: 1, rows } };
    },
  });
  await page.goto('/dashboard/payments');
  const csv =
    'Receipt No.,Completion Time,Transaction Status,Withdrawn,Other Party Info\nSLA1B2C3D4,2026-12-05 10:15:00,Completed,-2000,254712000001 - SYNTHETIC\n';
  await page
    .getByLabel('M-Pesa statement (CSV)')
    .setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(
    page.getByText('Checked: 1 to record, 0 already recorded, 1 skipped.'),
  ).toBeVisible();
  await expect(page.getByText('No full phone number in Other Party Info')).toBeVisible();

  await page.getByRole('button', { name: 'Record 1 payments' }).click();
  await expect(
    page.getByText('Imported: 1 recorded, 0 already recorded, 1 skipped.'),
  ).toBeVisible();
  expect(sent.map(({ body }) => body)).toEqual([{ csv, preview: true }, { csv }]);
  expect(sent.every(({ header }) => header === '1')).toBe(true);
});

test('offers an auditor the lot’s EUDR files, with what a risk check means', async ({ page }) => {
  const lotId = '01939c5e-7a00-7000-8000-0000000000f0';
  await serve(page, {
    'GET me': {
      json: {
        ...manager,
        role: 'auditor',
        organisation: { ...manager.organisation, type: 'importer' },
      },
    },
    [`GET lots/${lotId}`]: {
      json: {
        id: lotId,
        code: 'L-7K3M9Q2X',
        crop: 'coffee',
        productForm: 'parchment',
        status: 'dispatched',
        organisationId: ORG,
        holderOrganisationId: ORG,
        availableKg: '0.000',
        producedKg: '10.000',
        createdAt: '2026-12-09T06:00:00.000Z',
        inputs: [],
        dispatches: [],
        flags: [],
      },
    },
  });
  await page.goto(`/dashboard/lots/${lotId}`);
  await expect(page.getByRole('heading', { name: 'Lot L-7K3M9Q2X' })).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Download the evidence pack (ZIP)' }),
  ).toHaveAttribute('href', `/api/lots/${lotId}/evidence-pack`);
  await expect(
    page.getByRole('button', { name: 'Check the plots’ deforestation risk' }),
  ).toBeVisible();
  await expect(page.getByText('not a statement that anything is EUDR compliant')).toBeVisible();
  // Auditors read; they don't add inputs or dispatch.
  await expect(page.getByRole('button', { name: 'Add input' })).toHaveCount(0);
});
