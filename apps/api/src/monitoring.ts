// Error monitoring (SPEC Milestone 8). Everything that needs a person's attention is already logged
// at error level: failed requests, failed workers, and anchor batches unconfirmed after 30 minutes.
// With ERROR_REPORT_URL set, each such log entry is also posted, as JSON, to that address, such as
// a chat webhook or an error tracker's ingest endpoint.
//
// Only safe fields are sent: the log message, which is fixed text in the code, and an allow-list of
// codes and IDs. Never request bodies, error messages or stacks, which can contain personal data.

const ERROR_LEVEL = 50;
/** At most this many reports a minute, so an outage can't flood the receiver. */
const MAX_PER_MINUTE = 30;

/** Fields copied from a log entry. Each holds a code, a status or a record ID, never free text. */
const SAFE_FIELDS = [
  'alert',
  'error',
  'errorName',
  'errorCode',
  'sqlState',
  'step',
  'batchId',
  'deliveryId',
  'paymentId',
  'status',
  'attempts',
  'minutes',
] as const;

export interface ErrorReport {
  readonly service: 'api';
  readonly environment: string;
  readonly level: 'error' | 'fatal';
  readonly message: string;
  readonly fields: Record<string, string | number | boolean>;
  readonly requestId: string | null;
  readonly at: string;
}

export type ErrorReportSender = (report: ErrorReport) => Promise<void>;
type Send = ErrorReportSender;

function safeValue(value: unknown): string | number | boolean | null {
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.slice(0, 200);
  return null;
}

/** What a pino log call's arguments would report: (fields, message) or (message) or (error, message). */
export function toReport(
  args: readonly unknown[],
  level: number,
  environment: string,
  requestId: string | null,
): ErrorReport {
  const [first, second] = args;
  const fields: Record<string, string | number | boolean> = {};
  let message = typeof first === 'string' ? first : typeof second === 'string' ? second : '';
  if (first instanceof Error) {
    fields.errorName = first.name.slice(0, 100);
  } else if (first && typeof first === 'object') {
    const object = first as Record<string, unknown>;
    for (const name of SAFE_FIELDS) {
      const value = safeValue(object[name]);
      if (value !== null) fields[name] = value;
    }
    const err = object.err;
    if (err instanceof Error) fields.errorName = err.name.slice(0, 100);
  }
  message = message.slice(0, 200);
  return {
    service: 'api',
    environment,
    level: level >= 60 ? 'fatal' : 'error',
    message,
    fields,
    requestId,
    at: new Date().toISOString(),
  };
}

export function postTo(url: string, fetchImpl: typeof fetch = fetch): Send {
  return async (report) => {
    await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(report),
      signal: AbortSignal.timeout(5000),
    });
  };
}

/**
 * pino's logMethod hook. It logs as usual, then sends error and fatal entries, in the background
 * and at most MAX_PER_MINUTE a minute. A failed send is ignored: monitoring never breaks the API.
 */
export function errorReportingHook(send: Send, environment: string, now = () => Date.now()) {
  let windowStart = now();
  let sent = 0;
  return function logMethod(
    this: { bindings?: () => Record<string, unknown> },
    args: unknown[],
    method: (...values: unknown[]) => void,
    level: number,
  ): void {
    method.apply(this, args);
    if (level < ERROR_LEVEL) return;
    if (now() - windowStart >= 60_000) {
      windowStart = now();
      sent = 0;
    }
    if (sent >= MAX_PER_MINUTE) return;
    sent += 1;
    const bindings = typeof this.bindings === 'function' ? this.bindings() : {};
    const requestId = typeof bindings.reqId === 'string' ? bindings.reqId : null;
    send(toReport(args, level, environment, requestId)).catch(() => undefined);
  };
}
