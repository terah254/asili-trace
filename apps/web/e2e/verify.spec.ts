import { expect, test, type Page } from '@playwright/test';
import {
  complianceEvent,
  eventIds,
  lot,
  LOT_CODE,
  MIRROR,
  mirrorMessage,
  origin,
  SEQUENCE,
  tampered,
  TOPIC,
  verifiable,
} from './fixtures';

// SPEC section 9, Milestone 4: the verify page shows ✓ using data the browser fetches from the
// mirror node itself, and ✗ when one byte of a payload changes. Playwright answers in place of our
// API and of Hedera's mirror node, so the tests can also play a lying API.

/** Serves our API's answers, and the mirror node's message. Returns the mirror requests made. */
async function serve(
  page: Page,
  api: Record<string, unknown>,
  mirror: ReturnType<typeof mirrorMessage> = mirrorMessage(),
) {
  const mirrorRequests: string[] = [];
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\//, '');
    const body = api[path];
    await route.fulfill(
      body === undefined
        ? { status: 404, json: { error: { code: 'not_found', message: 'Not found' } } }
        : { json: body },
    );
  });
  await page.route(`${MIRROR}/**`, async (route) => {
    const url = route.request().url();
    mirrorRequests.push(url);
    await route.fulfill(
      url === `${MIRROR}/api/v1/topics/${TOPIC}/messages/${SEQUENCE}`
        ? { json: mirror, headers: { 'access-control-allow-origin': '*' } }
        : { status: 404, json: {}, headers: { 'access-control-allow-origin': '*' } },
    );
  });
  return mirrorRequests;
}

test('shows ✓ for a record that matches what Hedera recorded', async ({ page }) => {
  const mirrorRequests = await serve(page, { [`verify/${eventIds[0]}`]: verifiable(0) });
  await page.goto(`/verify/${eventIds[0]}`);

  const verdict = page.getByRole('status');
  await expect(verdict).toContainText('Verified');
  await expect(verdict).toContainText('has not changed since Hedera recorded it');
  await expect(page.locator('.checks li.pass')).toHaveCount(4);
  // The browser asked the mirror node itself.
  expect(mirrorRequests).toEqual([`${MIRROR}/api/v1/topics/${TOPIC}/messages/${SEQUENCE}`]);
});

test('shows ✗ when one byte of the payload is changed', async ({ page }) => {
  await serve(page, { [`verify/${eventIds[0]}`]: tampered(0) });
  await page.goto(`/verify/${eventIds[0]}`);

  const verdict = page.getByRole('status');
  await expect(verdict).toContainText('Not verified');
  await expect(verdict).toContainText('don’t match its fingerprint');
  await expect(page.locator('.checks li.fail')).toHaveCount(2);
});

test('shows ✗ when someone else posted the message on Hedera', async ({ page }) => {
  await serve(
    page,
    { [`verify/${eventIds[1]}`]: verifiable(1) },
    mirrorMessage({ payer: '0.0.666' }),
  );
  await page.goto(`/verify/${eventIds[1]}`);

  await expect(page.getByRole('status')).toContainText('Not verified');
  await expect(page.getByRole('status')).toContainText('someone else posted it');
});

test('says when a record does not exist', async ({ page }) => {
  await serve(page, {});
  await page.goto(`/verify/${eventIds[2]}`);
  await expect(page.getByRole('status')).toContainText('There is no record with this ID.');
});

test('checks every record in a lot’s history', async ({ page }) => {
  await serve(page, { [`verify/lot/${LOT_CODE}`]: lot() });
  await page.goto(`/verify/lot/${LOT_CODE}`);

  await expect(page.getByRole('status')).toContainText('Partly verified');
  await expect(page.getByRole('status')).toContainText('3 of 4 records are verified');
  await expect(page.locator('.history-pass')).toHaveCount(3);
  await expect(page.locator('.history-wait')).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Delivery recorded' }).first()).toHaveAttribute(
    'href',
    `/verify/${eventIds[0]}`,
  );
});

test('the QR origin page shows where the lot came from, with no personal data', async ({
  page,
}) => {
  await serve(page, { [`origin/${LOT_CODE}`]: origin(), [`verify/lot/${LOT_CODE}`]: lot() });
  await page.goto(`/o/${LOT_CODE}`);

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Where this lot came from');
  await expect(page.locator('.details')).toContainText('Nyeri, Kenya');
  await expect(page.locator('.details')).toContainText('Synthetic Farmers Cooperative');
  await expect(
    page.getByText('Synthetic Farmers Cooperative sent it to Synthetic Mill'),
  ).toBeVisible();
  await expect(page.getByRole('status')).toContainText('3 of 4 records are verified');
  await expect(page.getByRole('link', { name: /See every record/ })).toHaveAttribute(
    'href',
    `/verify/lot/${LOT_CODE}`,
  );
});

// SPEC section 7.6: a risk check's signature is checked in the browser, and the page says it is a
// risk assessment, never that anything is "EUDR compliant".
test('shows a deforestation risk check, checks its signature, and says what it means', async ({
  page,
}) => {
  const event = complianceEvent();
  await serve(page, { [`verify/${event.event.id}`]: event });
  await page.goto(`/verify/${event.event.id}`);

  const section = page.locator('section', {
    has: page.getByRole('heading', { name: 'Deforestation risk check' }),
  });
  await expect(section).toContainText('Low risk');
  await expect(section).toContainText('whisp-mock 1');
  await expect(section).toContainText('✓ Signed by the compliance agent');
  await expect(section).toContainText('Test result');
  await expect(section).toContainText('not a statement that anything is EUDR compliant');
});

test('shows ✗ when a risk check was changed after it was signed', async ({ page }) => {
  const event = complianceEvent('high');
  await serve(page, { [`verify/${event.event.id}`]: event });
  await page.goto(`/verify/${event.event.id}`);

  const section = page.locator('section', {
    has: page.getByRole('heading', { name: 'Deforestation risk check' }),
  });
  await expect(section).toContainText('High risk');
  await expect(section).toContainText('✗ The signature does not match');
});

test('lists risk checks in a lot’s history, with what they mean', async ({ page }) => {
  const body = lot();
  await serve(page, {
    [`verify/lot/${LOT_CODE}`]: { ...body, events: [...body.events, complianceEvent()] },
  });
  await page.goto(`/verify/lot/${LOT_CODE}`);

  await expect(page.locator('.history li').last()).toContainText(
    'Deforestation risk check · Low risk (test result)',
  );
  await expect(page.getByText('The importer remains responsible')).toBeVisible();
});
