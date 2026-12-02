import {
  createDeliverySchema,
  createPlotSchema,
  registerFarmerSchema,
  type Crop,
} from '@asili-trace/shared';
import type { PointCapture, WalkCapture } from './capture';
import type { SqlDatabase, SqlExecutor } from './database';

/** A problem the clerk can fix, with a code the app translates. */
export class RecordError extends Error {
  override readonly name = 'RecordError';

  constructor(
    readonly code:
      | 'consent_not_read'
      | 'consent_required'
      | 'unknown_farmer'
      | 'unknown_plot'
      | 'plot_rejected'
      | 'wrong_crop',
  ) {
    super(code);
  }
}

export interface FarmerRow {
  id: string;
  member_number: string;
  full_name: string;
  has_consent: number;
  sync: 'synced' | 'pending' | 'failed';
}

export interface PlotRow {
  id: string;
  farmer_id: string;
  crop: Crop;
  capture_method: string;
  area_ha: string | null;
  status: 'pending' | 'ok' | 'flagged' | 'rejected';
  sync: 'synced' | 'pending' | 'failed';
}

export interface TodaySummary {
  deliveries: number;
  kilograms: string;
  farmersRegistered: number;
  plotsMapped: number;
}

export interface NewFarmer {
  memberNumber: string;
  fullName: string;
  phone?: string;
  nationalId?: string;
  gender?: 'female' | 'male' | 'other';
  consentTextVersion: string;
  /** The clerk confirms they read the consent text aloud and the farmer agreed. */
  consentReadAloud: boolean;
}

export interface NewDelivery {
  farmerId: string;
  plotId: string;
  crop: Crop;
  weightKg: string;
  grade: string;
  collectionPoint: string;
}

/**
 * Everything a clerk records. Each action saves the local record and the request that will send
 * it in one transaction, so a record can't be saved without its request, or the other way round.
 * Requests are checked with the same schemas as the server before they're queued.
 */
export class FieldRecords {
  constructor(
    private readonly db: SqlDatabase,
    private readonly newId: () => string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async registerFarmer(input: NewFarmer): Promise<string> {
    if (!input.consentReadAloud) throw new RecordError('consent_not_read');
    const id = this.newId();
    const at = this.now().toISOString();
    const body = registerFarmerSchema.parse({
      id,
      memberNumber: input.memberNumber,
      fullName: input.fullName,
      ...(input.phone ? { phone: input.phone } : {}),
      ...(input.nationalId ? { nationalId: input.nationalId } : {}),
      ...(input.gender ? { gender: input.gender } : {}),
      consent: { textVersion: input.consentTextVersion, channel: 'in_person', givenAt: at },
    });

    await this.db.transaction(async (tx) => {
      await tx.run(
        `INSERT INTO farmer (id, member_number, full_name, has_consent, sync, updated_at)
         VALUES (?, ?, ?, 1, 'pending', ?)`,
        [id, body.memberNumber, body.fullName, at],
      );
      await this.#queue(tx, 'POST', '/farmers', body, 'farmer', id, at);
    });
    return id;
  }

  async giveConsent(farmerId: string, textVersion: string, readAloud: boolean): Promise<void> {
    if (!readAloud) throw new RecordError('consent_not_read');
    const at = this.now().toISOString();
    await this.db.transaction(async (tx) => {
      await this.#farmer(tx, farmerId);
      await tx.run(`UPDATE farmer SET has_consent = 1, updated_at = ? WHERE id = ?`, [
        at,
        farmerId,
      ]);
      const body = { textVersion, channel: 'in_person', givenAt: at };
      await this.#queue(tx, 'POST', `/farmers/${farmerId}/consents`, body, 'farmer', farmerId, at);
    });
  }

  /** From now on, the app refuses new plots and deliveries for this farmer. */
  async withdrawConsent(farmerId: string): Promise<void> {
    const at = this.now().toISOString();
    await this.db.transaction(async (tx) => {
      await this.#farmer(tx, farmerId);
      await tx.run(`UPDATE farmer SET has_consent = 0, updated_at = ? WHERE id = ?`, [
        at,
        farmerId,
      ]);
      const path = `/farmers/${farmerId}/consents/withdraw`;
      await this.#queue(tx, 'POST', path, { channel: 'in_person' }, 'farmer', farmerId, at);
    });
  }

  async savePlot(
    farmerId: string,
    crop: Crop,
    capture: PointCapture | WalkCapture,
  ): Promise<string> {
    const id = this.newId();
    const at = this.now().toISOString();
    const body = createPlotSchema.parse({ id, crop, ...capture });

    await this.db.transaction(async (tx) => {
      const farmer = await this.#farmer(tx, farmerId);
      if (!farmer.has_consent) throw new RecordError('consent_required');
      await tx.run(
        `INSERT INTO plot (id, farmer_id, crop, capture_method, area_ha, status, sync, created_at)
         VALUES (?, ?, ?, ?, NULL, 'pending', 'pending', ?)`,
        [id, farmerId, crop, capture.captureMethod, at],
      );
      await this.#queue(tx, 'POST', `/farmers/${farmerId}/plots`, body, 'plot', id, at);
    });
    return id;
  }

  async recordDelivery(input: NewDelivery): Promise<string> {
    const id = this.newId();
    const at = this.now().toISOString();
    const body = createDeliverySchema.parse({ id, ...input, deliveredAt: at });

    await this.db.transaction(async (tx) => {
      const farmer = await this.#farmer(tx, input.farmerId);
      if (!farmer.has_consent) throw new RecordError('consent_required');
      const plot = await tx.get<PlotRow>(`SELECT * FROM plot WHERE id = ? AND farmer_id = ?`, [
        input.plotId,
        input.farmerId,
      ]);
      if (!plot) throw new RecordError('unknown_plot');
      if (plot.status === 'rejected') throw new RecordError('plot_rejected');
      if (plot.crop !== input.crop) throw new RecordError('wrong_crop');

      await tx.run(
        `INSERT INTO delivery (id, farmer_id, plot_id, crop, weight_kg, grade, delivered_at,
           collection_point, sync, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        [
          id,
          body.farmerId,
          body.plotId,
          body.crop,
          body.weightKg,
          body.grade,
          at,
          body.collectionPoint,
          at,
        ],
      );
      await this.#queue(tx, 'POST', '/deliveries', body, 'delivery', id, at);
    });
    return id;
  }

  /** Farmers whose name or member number contains the search text. */
  searchFarmers(search = '', limit = 50): Promise<FarmerRow[]> {
    const pattern = `%${search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return this.db.all<FarmerRow>(
      `SELECT * FROM farmer
       WHERE full_name LIKE ? ESCAPE '\\' OR member_number LIKE ? ESCAPE '\\'
       ORDER BY full_name LIMIT ?`,
      [pattern, pattern, limit],
    );
  }

  farmer(id: string): Promise<FarmerRow | null> {
    return this.db.get<FarmerRow>(`SELECT * FROM farmer WHERE id = ?`, [id]);
  }

  plotsFor(farmerId: string): Promise<PlotRow[]> {
    return this.db.all<PlotRow>(`SELECT * FROM plot WHERE farmer_id = ? ORDER BY created_at`, [
      farmerId,
    ]);
  }

  consentTexts(): Promise<{ version: string; language: string; body: string }[]> {
    return this.db.all(`SELECT * FROM consent_text ORDER BY version`);
  }

  /** What this phone recorded today, by its own clock. */
  async today(): Promise<TodaySummary> {
    const start = new Date(this.now());
    start.setHours(0, 0, 0, 0);
    const since = start.toISOString();
    const deliveries = await this.db.get<{ count: number; grams: number | null }>(
      // Summed in grams, so decimals don't add up wrongly.
      `SELECT count(*) AS count, sum(CAST(round(CAST(weight_kg AS REAL) * 1000) AS INTEGER)) AS grams
       FROM delivery WHERE created_at >= ?`,
      [since],
    );
    // The outbox keeps a row for every request this phone made, even after it's sent.
    const count = async (pathPattern: string) =>
      (
        await this.db.get<{ count: number }>(
          `SELECT count(*) AS count FROM outbox WHERE path LIKE ? AND created_at >= ?`,
          [pathPattern, since],
        )
      )?.count ?? 0;
    return {
      deliveries: deliveries?.count ?? 0,
      kilograms: ((deliveries?.grams ?? 0) / 1000).toFixed(3),
      farmersRegistered: await count('/farmers'),
      plotsMapped: await count('/farmers/%/plots'),
    };
  }

  async #farmer(tx: SqlExecutor, id: string): Promise<FarmerRow> {
    const farmer = await tx.get<FarmerRow>(`SELECT * FROM farmer WHERE id = ?`, [id]);
    if (!farmer) throw new RecordError('unknown_farmer');
    return farmer;
  }

  async #queue(
    tx: SqlExecutor,
    method: 'POST',
    path: string,
    body: unknown,
    entityType: 'farmer' | 'plot' | 'delivery',
    entityId: string,
    at: string,
  ): Promise<void> {
    await tx.run(
      `INSERT INTO outbox (id, seq, method, path, body, entity_type, entity_id, state, created_at)
       VALUES (?, (SELECT coalesce(max(seq), 0) + 1 FROM outbox), ?, ?, ?, ?, ?, 'pending', ?)`,
      [this.newId(), method, path, JSON.stringify(body), entityType, entityId, at],
    );
  }
}
