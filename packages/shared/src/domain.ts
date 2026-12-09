import { z } from 'zod';

// These lists must match the database enums. An API test checks that they do.
export const organisationTypes = ['cooperative', 'processor', 'exporter', 'importer'] as const;
export const userRoles = [
  'clerk',
  'coop_manager',
  'processor',
  'exporter',
  'auditor',
  'admin',
] as const;
export const crops = ['coffee', 'macadamia'] as const;
export const consentChannels = ['in_person', 'ussd'] as const;
export const captureMethods = ['point', 'walked_polygon', 'drawn_polygon'] as const;
export const genders = ['female', 'male', 'other'] as const;
export const languages = ['en', 'sw'] as const;
export const productForms = ['cherry', 'parchment', 'green', 'nuts_in_shell', 'kernel'] as const;
export const processes = ['pulping', 'drying', 'milling', 'cracking', 'sorting'] as const;

/** The forms each crop can take. Deliveries arrive in the first form listed. */
export const cropForms = {
  coffee: ['cherry', 'parchment', 'green'],
  macadamia: ['nuts_in_shell', 'kernel'],
} as const satisfies Record<(typeof crops)[number], readonly (typeof productForms)[number][]>;

export type OrganisationType = (typeof organisationTypes)[number];
export type UserRole = (typeof userRoles)[number];
export type Crop = (typeof crops)[number];
export type Language = (typeof languages)[number];
export type ProductForm = (typeof productForms)[number];
export type Process = (typeof processes)[number];
export type ConsentChannel = (typeof consentChannels)[number];
export type CaptureMethod = (typeof captureMethods)[number];

/**
 * True if the text has half of a UTF-16 surrogate pair on its own, which RFC 8785 doesn't allow.
 * Written out instead of using `String.prototype.isWellFormed`, which the field app's JavaScript
 * engine (Hermes) may not have.
 */
export function hasLoneSurrogate(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

const shortText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    // PostgreSQL can't store NUL, and RFC 8785 doesn't allow lone surrogates.
    .refine(
      (text) => !text.includes('\0') && !hasLoneSurrogate(text),
      'Contains invalid characters',
    );

/**
 * A positive decimal sent as a string, so it never passes through a floating-point number.
 * The digit limits match the database column.
 */
const decimalString = (integerDigits: number, scale: number) =>
  z
    .string()
    .regex(
      new RegExp(`^(0|[1-9]\\d{0,${integerDigits - 1}})(\\.\\d{1,${scale}})?$`),
      `Must be a positive decimal string with up to ${scale} decimal places`,
    )
    .refine((value) => /[1-9]/.test(value), 'Must be more than zero');

/**
 * An ID the field app chose for a new record, so records saved offline can refer to each other.
 * Must be a UUIDv7, like the IDs the API creates.
 */
const clientId = z.uuid({ version: 'v7' }).optional();

/** The `Idempotency-Key` header that makes a retried request safe. Any UUID version. */
export const idempotencyKeySchema = z.uuid();

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const timestamp = z.iso.datetime({ offset: true });

// --- Sign-in -----------------------------------------------------------------

export const passwordSchema = z.string().min(12).max(128);
export const pinSchema = z.string().regex(/^\d{6}$/, 'Must be 6 digits');

export const passwordLoginSchema = z.strictObject({
  email,
  password: z.string().min(1).max(128),
});

export const deviceLoginSchema = z.strictObject({
  deviceId: z.uuid(),
  deviceSecret: z.string().min(1).max(128),
  pin: pinSchema,
});

export const refreshSchema = z.strictObject({ refreshToken: z.string().min(1).max(128) });

// --- Organisations, users and devices ----------------------------------------

export const createOrganisationSchema = z.strictObject({
  type: z.enum(organisationTypes),
  name: shortText(200),
  county: shortText(100),
});

/** Clerks sign in with a registered device and a PIN. Everyone else uses email and password. */
export const createUserSchema = z.discriminatedUnion('role', [
  z.strictObject({
    role: z.literal('clerk'),
    organisationId: z.uuid(),
    name: shortText(200),
    pin: pinSchema,
  }),
  z.strictObject({
    role: z.enum(['coop_manager', 'processor', 'exporter', 'auditor']),
    organisationId: z.uuid(),
    name: shortText(200),
    email,
    password: passwordSchema,
  }),
]);

export const registerDeviceSchema = z.strictObject({
  userId: z.uuid(),
  label: shortText(100),
});

// --- Farmers and consent -----------------------------------------------------

/** Kenyan phone number in international format, for example +254700000000. */
const kenyanPhone = z.string().regex(/^\+254[17]\d{8}$/, 'Must look like +254700000000');
const nationalId = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{5,20}$/, 'Must be 5 to 20 letters or digits');

/** USSD consent arrives through Milestone 3's signed callback, so staff can't record it here. */
export const giveConsentSchema = z.strictObject({
  textVersion: shortText(50),
  channel: z.literal('in_person'),
  givenAt: timestamp,
});

export const withdrawConsentSchema = z.strictObject({ channel: z.literal('in_person') });

export const registerFarmerSchema = z.strictObject({
  id: clientId,
  memberNumber: shortText(50),
  fullName: shortText(200),
  phone: kenyanPhone.optional(),
  nationalId: nationalId.optional(),
  gender: z.enum(genders).optional(),
  /** For SMS receipts and the USSD menu. Swahili if not given. */
  preferredLanguage: z.enum(languages).optional(),
  consent: giveConsentSchema,
});

/** Corrections to a farmer's details. `null` clears an optional field. */
export const updateFarmerSchema = z
  .strictObject({
    memberNumber: shortText(50).optional(),
    fullName: shortText(200).optional(),
    phone: kenyanPhone.nullable().optional(),
    nationalId: nationalId.nullable().optional(),
    gender: z.enum(genders).nullable().optional(),
    preferredLanguage: z.enum(languages).optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Include at least one field to change');

// --- Plots -------------------------------------------------------------------

/** Longitude then latitude, in WGS 84 degrees. */
const position = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);

/**
 * The most positions a polygon can have, counting every ring. This is a safety limit, not an
 * agronomic one. Comparing two complex shapes can take time proportional to the square of their
 * size, and larger ones could keep the database busy for too long.
 */
export const MAX_POLYGON_POSITIONS = 500;

const linearRing = z
  .array(position)
  .min(4)
  .max(MAX_POLYGON_POSITIONS)
  .refine((ring) => {
    const first = ring[0];
    const last = ring.at(-1);
    return first?.[0] === last?.[0] && first?.[1] === last?.[1];
  }, 'The first and last positions must be the same');

export const pointSchema = z.strictObject({ type: z.literal('Point'), coordinates: position });
export const polygonSchema = z.strictObject({
  type: z.literal('Polygon'),
  coordinates: z
    .array(linearRing)
    .min(1)
    .max(20)
    .refine(
      (rings) => rings.reduce((total, ring) => total + ring.length, 0) <= MAX_POLYGON_POSITIONS,
      `Must have at most ${MAX_POLYGON_POSITIONS} positions in total`,
    ),
});

export type PlotGeometry = z.infer<typeof pointSchema> | z.infer<typeof polygonSchema>;

/** Phones report long decimals. The API rounds to the column's two decimal places. */
const gpsAccuracyM = z.number().min(0).max(100_000);

/**
 * When each point of a walked boundary was recorded, and how accurate it was. There is one entry
 * for each position of the outer ring, except the last, which repeats the first.
 */
const track = z
  .array(
    z.strictObject({
      at: z.number().int().positive(),
      accuracyM: gpsAccuracyM,
    }),
  )
  .min(3)
  .max(MAX_POLYGON_POSITIONS)
  .refine(
    (points) =>
      points.every((point, index) => index === 0 || point.at > (points[index - 1]?.at ?? 0)),
    'Times must increase from one point to the next',
  );

const plotFields = {
  id: clientId,
  crop: z.enum(crops),
  mockedLocation: z.boolean(),
  capturedAt: timestamp,
};

/** GPS captures must include their accuracy, so leaving it out can't avoid the accuracy check. */
export const createPlotSchema = z.discriminatedUnion('captureMethod', [
  z.strictObject({
    ...plotFields,
    captureMethod: z.literal('point'),
    geometry: pointSchema,
    gpsAccuracyM,
  }),
  z
    .strictObject({
      ...plotFields,
      captureMethod: z.literal('walked_polygon'),
      geometry: polygonSchema,
      /** The worst accuracy in `track`. */
      gpsAccuracyM,
      track,
    })
    .refine(({ geometry, track }) => track.length === (geometry.coordinates[0]?.length ?? 0) - 1, {
      message: 'Needs one track point for each position of the outer ring except the last',
      path: ['track'],
    })
    .refine(
      ({ gpsAccuracyM, track }) => gpsAccuracyM === Math.max(...track.map((p) => p.accuracyM)),
      {
        message: 'Must be the worst accuracy in the track',
        path: ['gpsAccuracyM'],
      },
    ),
  z.strictObject({
    ...plotFields,
    captureMethod: z.literal('drawn_polygon'),
    geometry: polygonSchema,
  }),
]);

// --- Deliveries --------------------------------------------------------------

export const createDeliverySchema = z.strictObject({
  id: clientId,
  farmerId: z.uuid(),
  plotId: z.uuid(),
  crop: z.enum(crops),
  /** Kilograms, matching numeric(12,3). */
  weightKg: decimalString(9, 3),
  grade: shortText(50),
  deliveredAt: timestamp,
  collectionPoint: shortText(200),
});

export type CreatePlotInput = z.infer<typeof createPlotSchema>;
export type CreateDeliveryInput = z.infer<typeof createDeliverySchema>;

// --- Lots, processing and dispatch -------------------------------------------

const weightKg = decimalString(9, 3);

export const createLotSchema = z
  .strictObject({
    id: clientId,
    crop: z.enum(crops),
    productForm: z.enum(productForms),
  })
  .refine(({ crop, productForm }) => (cropForms[crop] as readonly string[]).includes(productForm), {
    message: 'This crop does not come in this form',
    path: ['productForm'],
  });

/** Whole deliveries, or part of another lot of the same crop and form. */
export const addLotInputsSchema = z.strictObject({
  inputs: z
    .array(
      z.union([
        z.strictObject({ deliveryId: z.uuid() }),
        z.strictObject({ lotId: z.uuid(), weightKg }),
      ]),
    )
    .min(1)
    .max(500),
});

/** Turns input lots into new output lots, which this request creates. */
export const recordTransformationSchema = z.strictObject({
  id: clientId,
  process: z.enum(processes),
  performedAt: timestamp,
  inputs: z
    .array(z.strictObject({ lotId: z.uuid(), weightKg }))
    .min(1)
    .max(50),
  outputs: z
    .array(z.strictObject({ id: clientId, productForm: z.enum(productForms), weightKg }))
    .min(1)
    .max(20),
});

export const dispatchLotSchema = z.strictObject({
  toOrganisationId: z.uuid(),
  dispatchedAt: timestamp,
});

export const receiveDispatchSchema = z.strictObject({
  receivedWeightKg: z
    .string()
    .regex(
      /^(0|[1-9]\d{0,8})(\.\d{1,3})?$/,
      'Must be a decimal string with up to 3 decimal places',
    ),
  receivedAt: timestamp,
});

/** A manager's account of why a flagged record is acceptable, or what was done about it. */
export const flagExplanationSchema = z.strictObject({ explanation: shortText(1000) });

export const flagStatuses = ['open', 'explained', 'resolved'] as const;

export type CreateLotInput = z.infer<typeof createLotSchema>;
export type RecordTransformationInput = z.infer<typeof recordTransformationSchema>;

// --- Quality tests (SPEC section 5 and section 7.4, rule 7) ---------------------------------------

export const qualityTestTypes = [
  'moisture',
  'maturity_float',
  'kernel_recovery',
  'cup_score',
  'other',
] as const;

export type QualityTestType = (typeof qualityTestTypes)[number];

/** A measurement that can be zero, such as 0% of kernels floating, sent as a string. */
const measurement = z
  .string()
  .regex(/^(0|[1-9]\d{0,8})(\.\d{1,3})?$/, 'Must be a decimal string with up to 3 decimal places');

/**
 * A quality test on a delivery or a lot. When the `quality.pass_marks` setting has a pass mark
 * for the crop and test, the API decides whether it passed, and the unit must match. Otherwise,
 * such as for "other", the tester says whether it passed.
 */
export const recordQualityTestSchema = z.strictObject({
  id: clientId,
  type: z.enum(qualityTestTypes),
  value: measurement,
  unit: shortText(20),
  testedAt: timestamp,
  passed: z.boolean().optional(),
});

export type RecordQualityTestInput = z.infer<typeof recordQualityTestSchema>;

// --- Payments (SPEC section 7.9) ----------------------------------------------

/** M-Pesa receipt codes are 10 capital letters and digits, such as NEF61H8J60. */
export const mpesaReceiptCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{10}$/, 'Must be the 10-character M-Pesa receipt code');

/** Kenyan shillings as a decimal string with up to 2 decimal places, more than 0. */
export const kesAmountSchema = decimalString(8, 2).refine((value) => Number(value) > 0, {
  message: 'Must be more than 0',
});

/** A payment made elsewhere, recorded by a manager. The platform never moves money. */
export const recordPaymentSchema = z.strictObject({
  farmerId: z.uuid(),
  amountKes: kesAmountSchema,
  mpesaReceiptCode: mpesaReceiptCodeSchema,
  paidAt: timestamp,
  /** The deliveries it paid for. If left out, every unpaid delivery up to the payment's time. */
  deliveryIds: z.array(z.uuid()).min(1).max(500).optional(),
});
export type RecordPaymentInput = z.infer<typeof recordPaymentSchema>;

/** The cooperative's M-Pesa statement, as CSV text. `preview` checks it without saving. */
export const importStatementSchema = z.strictObject({
  csv: z.string().min(1).max(5_000_000),
  preview: z.boolean().default(false),
});
