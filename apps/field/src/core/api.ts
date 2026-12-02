/** Where the app keeps secrets: expo-secure-store on the phone, a map in tests. */
export interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** The phone's registration, from `POST /devices`, entered once when the app is set up. */
export interface DeviceRegistration {
  readonly apiUrl: string;
  readonly deviceId: string;
  readonly deviceSecret: string;
}

export interface ApiResponse {
  readonly status: number;
  readonly body: unknown;
  /** Seconds the server asked us to wait, from Retry-After. */
  readonly retryAfter: number | null;
}

/** The request couldn't reach the server, or the server didn't answer in time. */
export class NetworkError extends Error {
  override readonly name = 'NetworkError';
}

/** The session has ended, so the clerk must enter their PIN again. Nothing is lost. */
export class SignedOutError extends Error {
  override readonly name = 'SignedOutError';
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const KEYS = {
  apiUrl: 'asili.api_url',
  deviceId: 'asili.device_id',
  deviceSecret: 'asili.device_secret',
  refreshToken: 'asili.refresh_token',
} as const;

const TIMEOUT_MS = 30_000;

/**
 * Talks to the Asili Trace API. The access token is only kept in memory. The refresh token and the
 * phone's secret are kept in the secret store.
 */
export class ApiClient {
  #accessToken: string | null = null;
  #refreshing: Promise<void> | null = null;

  constructor(
    private readonly secrets: SecretStore,
    private readonly fetchImpl: Fetch,
  ) {}

  async registration(): Promise<DeviceRegistration | null> {
    const [apiUrl, deviceId, deviceSecret] = await Promise.all([
      this.secrets.get(KEYS.apiUrl),
      this.secrets.get(KEYS.deviceId),
      this.secrets.get(KEYS.deviceSecret),
    ]);
    return apiUrl && deviceId && deviceSecret ? { apiUrl, deviceId, deviceSecret } : null;
  }

  async register(registration: DeviceRegistration): Promise<void> {
    const apiUrl = registration.apiUrl.replace(/\/+$/, '');
    if (!/^https?:\/\/[^/]+/.test(apiUrl)) throw new Error('The API address must start with http');
    await this.secrets.set(KEYS.apiUrl, apiUrl);
    await this.secrets.set(KEYS.deviceId, registration.deviceId.trim());
    await this.secrets.set(KEYS.deviceSecret, registration.deviceSecret.trim());
  }

  /** True if there's a session that can be refreshed without the PIN. */
  async hasSession(): Promise<boolean> {
    return (await this.secrets.get(KEYS.refreshToken)) !== null;
  }

  /** Signs in with the clerk's PIN. Throws SignedOutError for a wrong PIN or locked account. */
  async signIn(pin: string): Promise<void> {
    const registration = await this.registration();
    if (!registration) throw new SignedOutError('This phone is not set up');
    const response = await this.#send(registration.apiUrl, 'POST', '/auth/device-login', {
      deviceId: registration.deviceId,
      deviceSecret: registration.deviceSecret,
      pin,
    });
    if (response.status !== 200) throw new SignedOutError('Sign-in was refused');
    await this.#keepTokens(response.body);
  }

  async signOut(): Promise<void> {
    const refreshToken = await this.secrets.get(KEYS.refreshToken);
    const registration = await this.registration();
    this.#accessToken = null;
    await this.secrets.delete(KEYS.refreshToken);
    if (refreshToken && registration) {
      // Best effort: the session ends on the server too if this gets through.
      await this.#send(registration.apiUrl, 'POST', '/auth/logout', { refreshToken }).catch(
        () => undefined,
      );
    }
  }

  /**
   * Sends a request as the signed-in clerk. Refreshes the access token once if it has expired.
   * Throws NetworkError if the server can't be reached, and SignedOutError if the PIN is needed.
   */
  async request(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<ApiResponse> {
    const registration = await this.registration();
    if (!registration) throw new SignedOutError('This phone is not set up');
    if (!this.#accessToken) await this.#refresh(registration.apiUrl);

    const send = () =>
      this.#send(registration.apiUrl, method, path, body, this.#accessToken, idempotencyKey);
    let response = await send();
    if (response.status === 401) {
      await this.#refresh(registration.apiUrl);
      response = await send();
      if (response.status === 401) throw new SignedOutError('The session has ended');
    }
    return response;
  }

  /** Only one refresh at a time: a refresh token works once. */
  async #refresh(apiUrl: string): Promise<void> {
    this.#refreshing ??= (async () => {
      try {
        const refreshToken = await this.secrets.get(KEYS.refreshToken);
        if (!refreshToken) throw new SignedOutError('No session');
        const response = await this.#send(apiUrl, 'POST', '/auth/refresh', { refreshToken });
        if (response.status !== 200) {
          // The token is used or revoked. Asking for the PIN is the only way forward.
          await this.secrets.delete(KEYS.refreshToken);
          this.#accessToken = null;
          throw new SignedOutError('The session has ended');
        }
        await this.#keepTokens(response.body);
      } finally {
        this.#refreshing = null;
      }
    })();
    return this.#refreshing;
  }

  async #keepTokens(body: unknown): Promise<void> {
    const tokens = body as { accessToken?: unknown; refreshToken?: unknown };
    if (typeof tokens.accessToken !== 'string' || typeof tokens.refreshToken !== 'string') {
      throw new Error('The server sent an unexpected sign-in response');
    }
    await this.secrets.set(KEYS.refreshToken, tokens.refreshToken);
    this.#accessToken = tokens.accessToken;
  }

  async #send(
    apiUrl: string,
    method: string,
    path: string,
    body?: unknown,
    accessToken?: string | null,
    idempotencyKey?: string,
  ): Promise<ApiResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(`${apiUrl}${path}`, {
        method,
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
          ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      const retryAfter = Number(response.headers.get('retry-after'));
      return {
        status: response.status,
        body: text ? (JSON.parse(text) as unknown) : null,
        retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
      };
    } catch (error) {
      if (error instanceof SyntaxError) throw error;
      throw new NetworkError(error instanceof Error ? error.message : 'Network request failed');
    } finally {
      clearTimeout(timer);
    }
  }
}
