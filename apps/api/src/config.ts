import { hederaEntityId, hederaNetworks } from '@asili-trace/shared';
import { z } from 'zod';

const isSet = (value: string) => value.trim() !== '';

/** Docker Compose passes unset variables as empty strings. Treat those as not set. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

/**
 * 32 random bytes, base64-encoded. Zod normally still runs later object checks after a format
 * error. `abort` stops that, because those checks need the decoded bytes.
 */
const secretKey = z
  .base64({ abort: true })
  .transform((value) => Buffer.from(value, 'base64'))
  .refine((bytes) => bytes.length === 32);

const keyId = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);

/** Comma-separated `id:base64` pairs. */
const oldKeys = z
  .string()
  .default('')
  .transform((value) => value.split(',').filter(isSet))
  .pipe(
    z.array(
      z
        .string()
        .transform((entry) => entry.trim().split(':'))
        .pipe(z.tuple([keyId, secretKey])),
    ),
  );

/** Comma-separated exact origins, such as `https://app.example.org`. Wildcards aren't allowed. */
const origins = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .filter(isSet)
      .map((origin) => origin.trim()),
  )
  .pipe(
    z.array(
      z
        .url({ protocol: /^https?$/ })
        .refine((value) => URL.canParse(value) && new URL(value).origin === value),
    ),
  );

/** Comma-separated IP addresses or CIDR ranges. */
const addressList = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .filter(isSet)
      .map((address) => address.trim()),
  )
  .pipe(z.array(z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()])));

const configSchema = z
  .object({
    API_HOST: z.string().min(1).default('127.0.0.1'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    /**
     * Error and fatal log entries are also posted here as JSON, with only safe fields
     * (src/monitoring.ts), such as to a chat webhook or an error tracker. Off if empty.
     */
    ERROR_REPORT_URL: optional(z.url({ protocol: /^https$/ })),
    /** Names this installation in error reports, such as pilot or staging. */
    DEPLOYMENT_NAME: z
      .string()
      .regex(/^[a-z0-9-]{1,40}$/)
      .default('local'),

    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),

    APP_ENCRYPTION_KEY: secretKey,
    /** Saved with every encrypted value. Use a new ID whenever the key changes. */
    APP_ENCRYPTION_KEY_ID: keyId.default('k1'),
    /** Retired keys, only used to decrypt existing values. */
    APP_ENCRYPTION_OLD_KEYS: oldKeys,
    APP_HMAC_SECRET: secretKey,
    JWT_SECRET: secretKey,
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),

    CORS_ORIGINS: origins,
    /** Proxies allowed to set the client's address. Empty means X-Forwarded-For is ignored. */
    TRUSTED_PROXIES: addressList,
    /** Requests allowed per minute from one address. */
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),
    /** A lower limit for each sign-in route. */
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),

    /** "sandbox" uses Africa's Talking's sandbox, where nothing reaches real phones. */
    AT_USERNAME: z.string().min(1).default('sandbox'),
    /** SMS receipts are queued but not sent until this is set. */
    AT_API_KEY: optional(z.string().min(1)),
    /** A registered sender ID or short code. Africa's Talking's default is used if empty. */
    AT_SENDER_ID: optional(z.string().min(1).max(11)),
    /** The USSD code farmers dial, such as *384*123#. SMS receipts need it. */
    AT_USSD_CODE: optional(z.string().regex(/^\*[0-9*]+#$/)),
    /**
     * Part of the callback addresses given to Africa's Talking, which doesn't sign its callbacks.
     * Without it, the callback endpoints are turned off.
     */
    AT_CALLBACK_SECRET: optional(secretKey),
    /** How often the SMS worker checks for messages to send. */
    SMS_WORKER_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(3600).default(15),

    /** testnet, unless the project owner approves mainnet (SPEC rule 5). */
    HEDERA_NETWORK: z.enum(hederaNetworks).default('testnet'),
    /** The account that pays for topics and anchor messages, such as 0.0.12345. */
    HEDERA_OPERATOR_ID: optional(hederaEntityId),
    /**
     * Its private key, DER-encoded as hex (it starts with 30), which works for both ED25519 and
     * ECDSA keys. It's also every topic's submit key. Nothing is anchored until both are set.
     */
    HEDERA_OPERATOR_KEY: optional(z.string().regex(/^30[0-9a-fA-F]{60,400}$/)),
    /** The mirror node's REST API. Hedera's public mirror node for the network if empty. */
    HEDERA_MIRROR_URL: optional(z.url({ protocol: /^https?$/ })),
    /** How often new events are gathered into batches (SPEC section 7.2). */
    ANCHOR_INTERVAL_SECONDS: z.coerce.number().int().min(10).max(86_400).default(300),

    /**
     * The ML service, which scores deliveries (SPEC section 7.5) and runs the compliance agent
     * (SPEC section 7.6). Deliveries aren't scored, and plots aren't checked, if empty.
     */
    ML_URL: optional(z.url({ protocol: /^https?$/ })),
    /** How often the API checks for deliveries to score. */
    ANOMALY_WORKER_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(3600).default(30),
    /** The web app's address, for verification links in evidence packs. Links are paths if empty. */
    PUBLIC_WEB_URL: optional(z.url({ protocol: /^https?$/ })),

    /**
     * M-Pesa Daraja, to check payment receipts with the Transaction Status API (SPEC section 7.9).
     * The API never moves money. Payments stay "unverified" unless every MPESA_ setting is set.
     */
    MPESA_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
    MPESA_CONSUMER_KEY: optional(z.string().min(1).max(200)),
    MPESA_CONSUMER_SECRET: optional(z.string().min(1).max(200)),
    /** The cooperative's paybill or B2C short code, which made the payments (PartyA). */
    MPESA_SHORTCODE: optional(z.string().regex(/^\d{5,9}$/)),
    /** The API operator with the "Transaction Status query ORG API" role. */
    MPESA_INITIATOR_NAME: optional(z.string().min(1).max(100)),
    /** The initiator's password, encrypted with M-Pesa's certificate, as Daraja's portal makes it. */
    MPESA_SECURITY_CREDENTIAL: optional(z.string().regex(/^[A-Za-z0-9+/=]{20,2048}$/)),
    /** This API's public address, which Daraja posts results to. */
    MPESA_CALLBACK_URL: optional(z.url({ protocol: /^https$/ })),
    /** Part of the result addresses, because Daraja doesn't sign its callbacks. */
    MPESA_CALLBACK_SECRET: optional(secretKey),
    /** How often the API asks Daraja about payments that aren't verified yet. */
    PAYMENT_WORKER_INTERVAL_SECONDS: z.coerce.number().int().min(10).max(86_400).default(60),
  })
  .superRefine((config, context) => {
    // Half a Hedera account is a mistake, not a choice to turn anchoring off.
    if ((config.HEDERA_OPERATOR_ID === undefined) !== (config.HEDERA_OPERATOR_KEY === undefined)) {
      context.addIssue({
        code: 'custom',
        path: [
          config.HEDERA_OPERATOR_ID === undefined ? 'HEDERA_OPERATOR_ID' : 'HEDERA_OPERATOR_KEY',
        ],
        message: 'Set both HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY, or neither',
      });
    }

    // Daraja needs all of these. Some of them is a mistake, not a choice to turn it off.
    const mpesa = [
      'MPESA_CONSUMER_KEY',
      'MPESA_CONSUMER_SECRET',
      'MPESA_SHORTCODE',
      'MPESA_INITIATOR_NAME',
      'MPESA_SECURITY_CREDENTIAL',
      'MPESA_CALLBACK_URL',
      'MPESA_CALLBACK_SECRET',
    ] as const;
    const missing = mpesa.filter((name) => config[name] === undefined);
    if (missing.length > 0 && missing.length < mpesa.length) {
      for (const name of missing) {
        context.addIssue({
          code: 'custom',
          path: [name],
          message: 'Set every MPESA_ setting for Daraja, or none of them',
        });
      }
    }

    // Reusing a key for two purposes means that one leak breaks both.
    const keys: [string, Buffer][] = [
      ['APP_ENCRYPTION_KEY', config.APP_ENCRYPTION_KEY],
      ['APP_HMAC_SECRET', config.APP_HMAC_SECRET],
      ['JWT_SECRET', config.JWT_SECRET],
      ...(config.AT_CALLBACK_SECRET
        ? [['AT_CALLBACK_SECRET', config.AT_CALLBACK_SECRET] as [string, Buffer]]
        : []),
      ...(config.MPESA_CALLBACK_SECRET
        ? [['MPESA_CALLBACK_SECRET', config.MPESA_CALLBACK_SECRET] as [string, Buffer]]
        : []),
      ...config.APP_ENCRYPTION_OLD_KEYS.map(([, key]): [string, Buffer] => [
        'APP_ENCRYPTION_OLD_KEYS',
        key,
      ]),
    ];
    keys.forEach(([name, key], index) => {
      if (keys.slice(0, index).some(([, earlier]) => earlier.equals(key))) {
        context.addIssue({ code: 'custom', path: [name], message: 'Key is used twice' });
      }
    });

    const ids = [config.APP_ENCRYPTION_KEY_ID, ...config.APP_ENCRYPTION_OLD_KEYS.map(([id]) => id)];
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: 'custom',
        path: ['APP_ENCRYPTION_OLD_KEYS'],
        message: 'Key ID is used twice',
      });
    }
  });

export type Config = z.infer<typeof configSchema>;

/** Environment variables. A plain record, so the field app's React Native types don't apply. */
export type Environment = Record<string, string | undefined>;

/**
 * Reads configuration from environment variables and fails fast if any are invalid.
 * Error messages name the variable but never include its value, which may be a secret.
 */
export function loadConfig(env: Environment): Config {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))];
    throw new Error(`Invalid environment variables: ${names.join(', ')}`);
  }
  return result.data;
}
