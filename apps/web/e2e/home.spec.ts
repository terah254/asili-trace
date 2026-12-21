import { expect, test } from '@playwright/test';

test('the home page loads', async ({ page }) => {
  const response = await page.goto('/');

  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: 'Asili Trace' })).toBeVisible();
});

// SPEC Milestone 8 / OWASP ASVS: a strict Content Security Policy with a new nonce per request, and
// pages still work under it, with nothing blocked.
test('pages send a strict security policy, and work under it', async ({ page }) => {
  const blocked: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy|Refused to/i.test(message.text())) blocked.push(message.text());
  });
  const first = await page.goto('/login');
  const second = await page.request.get('/login');
  const policy = first?.headers()['content-security-policy'] ?? '';
  expect(policy).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
  expect(policy).not.toContain('unsafe-inline');
  expect(policy).toContain("frame-ancestors 'none'");
  expect(second.headers()['content-security-policy']).not.toBe(policy);
  expect(first?.headers()['x-content-type-options']).toBe('nosniff');

  // The sign-in form is React: typing into it only works if the page's scripts ran.
  await page.route('**/api/session', (route) =>
    route.fulfill({ status: 401, json: { error: { code: 'unauthenticated' } } }),
  );
  await page.getByLabel('Email address').fill('someone@example.test');
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('The email address or password is wrong.')).toBeVisible();
  expect(blocked).toEqual([]);
});
