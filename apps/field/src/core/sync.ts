import { NetworkError, SignedOutError, type ApiClient, type ApiResponse } from './api';
import type { SqlDatabase, SqlExecutor } from './database';

export interface SyncResult {
  /**
   * done: everything was sent. offline: the server couldn't be reached. busy: the server asked us
   * to wait. signed_out: the clerk must enter their PIN.
   */
  readonly state: 'done' | 'offline' | 'busy' | 'signed_out';
  readonly sent: number;
  readonly failed: number;
  /** Seconds to wait before trying again, when the server said so. */
  readonly retryAfter: number | null;
}

export interface SyncStatus {
  readonly pending: number;
  readonly failed: number;
  readonly lastSyncAt: string | null;
}

export interface FailedRequest {
  readonly id: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly error: string;
}

interface OutboxRow {
  id: string;
  method: 'POST';
  path: string;
  body: string;
  entity_type: 'farmer' | 'plot' | 'delivery';
  entity_id: string;
}

/** Downloads are refreshed at most this often, unless the clerk asks. Saves mobile data. */
const DOWNLOAD_EVERY_MS = 60 * 60 * 1000;
const PAGE_SIZE = 100;

/**
 * Sends the outbox in the order things were recorded, then downloads the cooperative's farmers,
 * plots and consent texts.
 *
 * Every request carries its outbox ID as its Idempotency-Key. If a response is lost, the request
 * is sent again with the same key, and the server returns what it already saved instead of saving
 * it twice. Only one sync runs at a time.
 */
export class SyncEngine {
  #running: Promise<SyncResult> | null = null;

  constructor(
    private readonly db: SqlDatabase,
    private readonly api: ApiClient,
    private readonly now: () => Date = () => new Date(),
  ) {}

  sync(options: { download?: boolean } = {}): Promise<SyncResult> {
    this.#running ??= this.#sync(options.download ?? false).finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async status(): Promise<SyncStatus> {
    const counts = await this.db.all<{ state: string; count: number }>(
      `SELECT state, count(*) AS count FROM outbox WHERE state <> 'done' GROUP BY state`,
    );
    const count = (state: string) => counts.find((row) => row.state === state)?.count ?? 0;
    const last = await this.db.get<{ value: string }>(
      `SELECT value FROM setting WHERE key = 'last_sync_at'`,
    );
    return { pending: count('pending'), failed: count('failed'), lastSyncAt: last?.value ?? null };
  }

  failedRequests(): Promise<FailedRequest[]> {
    return this.db.all<FailedRequest>(
      `SELECT id, entity_type AS entityType, entity_id AS entityId, error FROM outbox
       WHERE state = 'failed' ORDER BY seq`,
    );
  }

  async #sync(download: boolean): Promise<SyncResult> {
    let sent = 0;
    let failed = 0;
    try {
      for (;;) {
        const item = await this.db.get<OutboxRow>(
          `SELECT * FROM outbox WHERE state = 'pending' ORDER BY seq LIMIT 1`,
        );
        if (!item) break;

        const response = await this.api.request(
          item.method,
          item.path,
          JSON.parse(item.body) as unknown,
          item.id,
        );
        if (response.status >= 200 && response.status < 300) {
          await this.db.transaction((tx) => this.#accept(tx, item, response));
          sent += 1;
        } else if (isTemporary(response.status)) {
          await this.#noteAttempt(item.id, `HTTP ${response.status}`);
          return { state: 'busy', sent, failed, retryAfter: response.retryAfter };
        } else {
          await this.db.transaction((tx) => this.#refuse(tx, item, response));
          failed += 1;
        }
      }

      await this.#setting('last_sync_at', this.now().toISOString());
      const last = await this.db.get<{ value: string }>(
        `SELECT value FROM setting WHERE key = 'last_download_at'`,
      );
      const due = !last || this.now().getTime() - Date.parse(last.value) > DOWNLOAD_EVERY_MS;
      if (download || due) await this.#download();
      return { state: 'done', sent, failed, retryAfter: null };
    } catch (error) {
      if (error instanceof NetworkError)
        return { state: 'offline', sent, failed, retryAfter: null };
      if (error instanceof SignedOutError) {
        return { state: 'signed_out', sent, failed, retryAfter: null };
      }
      throw error;
    }
  }

  /** The server saved it: mark the request done, forget its body, and update the local record. */
  async #accept(tx: SqlExecutor, item: OutboxRow, response: ApiResponse): Promise<void> {
    await tx.run(
      `UPDATE outbox SET state = 'done', body = NULL, error = NULL, sent_at = ? WHERE id = ?`,
      [this.now().toISOString(), item.id],
    );
    const saved = (response.body ?? {}) as Record<string, unknown>;
    if (item.entity_type === 'farmer') {
      await tx.run(`UPDATE farmer SET sync = 'synced', has_consent = ? WHERE id = ?`, [
        saved.hasActiveConsent === false ? 0 : 1,
        item.entity_id,
      ]);
    } else if (item.entity_type === 'plot') {
      await tx.run(`UPDATE plot SET sync = 'synced', status = ?, area_ha = ? WHERE id = ?`, [
        typeof saved.status === 'string' ? saved.status : 'ok',
        typeof saved.areaHa === 'string' ? saved.areaHa : null,
        item.entity_id,
      ]);
    } else {
      await tx.run(`UPDATE delivery SET sync = 'synced' WHERE id = ?`, [item.entity_id]);
    }
  }

  /**
   * The server refused it, and sending it again won't help. Keep it for the clerk to see. Later
   * requests are still sent: if they depend on this one, the server refuses them too.
   */
  async #refuse(tx: SqlExecutor, item: OutboxRow, response: ApiResponse): Promise<void> {
    const error = (response.body as { error?: { code?: unknown; message?: unknown } } | null)
      ?.error;
    const description = `${String(error?.code ?? `HTTP ${response.status}`)}: ${String(error?.message ?? '')}`;
    await tx.run(
      `UPDATE outbox SET state = 'failed', attempts = attempts + 1, error = ? WHERE id = ?`,
      [description, item.id],
    );
    const table = { farmer: 'farmer', plot: 'plot', delivery: 'delivery' }[item.entity_type];
    // Only a failed creation marks the record. A failed consent change keeps the farmer as is.
    await tx.run(`UPDATE ${table} SET sync = 'failed' WHERE id = ? AND sync = 'pending'`, [
      item.entity_id,
    ]);
  }

  async #noteAttempt(id: string, error: string): Promise<void> {
    await this.db.run(`UPDATE outbox SET attempts = attempts + 1, error = ? WHERE id = ?`, [
      error,
      id,
    ]);
  }

  /**
   * Downloads the cooperative's farmers, plots (without exact locations) and consent texts. Records
   * still waiting to be sent are never overwritten.
   */
  async #download(): Promise<void> {
    const texts = await this.#get<{ items: { version: string; language: string; body: string }[] }>(
      '/consent-texts',
    );
    const farmers = await this.#pages<{
      id: string;
      memberNumber: string;
      fullName: string;
      hasActiveConsent: boolean;
    }>('/farmers');
    const plots = await this.#pages<{
      id: string;
      farmerId: string;
      crop: string;
      captureMethod: string;
      areaHa: string | null;
      status: string;
    }>('/plots');

    const at = this.now().toISOString();
    await this.db.transaction(async (tx) => {
      for (const text of texts.items) {
        await tx.run(
          `INSERT INTO consent_text (version, language, body) VALUES (?, ?, ?)
           ON CONFLICT (version) DO NOTHING`,
          [text.version, text.language, text.body],
        );
      }
      for (const farmer of farmers) {
        await tx.run(
          `INSERT INTO farmer (id, member_number, full_name, has_consent, sync, updated_at)
           VALUES (?, ?, ?, ?, 'synced', ?)
           ON CONFLICT (id) DO UPDATE SET member_number = excluded.member_number,
             full_name = excluded.full_name, has_consent = excluded.has_consent,
             updated_at = excluded.updated_at
           WHERE farmer.sync = 'synced'
             AND NOT EXISTS (SELECT 1 FROM outbox WHERE entity_id = farmer.id AND state = 'pending')`,
          [farmer.id, farmer.memberNumber, farmer.fullName, farmer.hasActiveConsent ? 1 : 0, at],
        );
      }
      for (const plot of plots) {
        await tx.run(
          `INSERT INTO plot (id, farmer_id, crop, capture_method, area_ha, status, sync, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'synced', ?)
           ON CONFLICT (id) DO UPDATE SET area_ha = excluded.area_ha, status = excluded.status
           WHERE plot.sync = 'synced'`,
          [plot.id, plot.farmerId, plot.crop, plot.captureMethod, plot.areaHa, plot.status, at],
        );
      }
      await tx.run(
        `INSERT INTO setting (key, value) VALUES ('last_download_at', ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        [at],
      );
    });
  }

  async #pages<T extends { id: string }>(path: string): Promise<T[]> {
    const items: T[] = [];
    let after = '';
    for (;;) {
      const query = `?limit=${PAGE_SIZE}${after ? `&after=${after}` : ''}`;
      const page = await this.#get<{ items: T[] }>(`${path}${query}`);
      items.push(...page.items);
      const last = page.items.at(-1);
      if (page.items.length < PAGE_SIZE || !last) return items;
      after = last.id;
    }
  }

  async #get<T>(path: string): Promise<T> {
    const response = await this.api.request('GET', path);
    if (response.status !== 200) {
      // Treated like being offline: the download is tried again next time.
      throw new NetworkError(`GET ${path} returned ${response.status}`);
    }
    return response.body as T;
  }

  async #setting(key: string, value: string): Promise<void> {
    await this.db.run(
      `INSERT INTO setting (key, value) VALUES (?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      [key, value],
    );
  }
}

/** Worth trying again later: a timeout, too many requests, or a problem on the server. */
function isTemporary(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}
