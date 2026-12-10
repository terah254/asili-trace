// Reads a cooperative's M-Pesa statement, exported as CSV from the M-Pesa business portal
// (SPEC section 7.9). Safaricom doesn't publish the format. The column names below are the ones
// that third-party reconciliation tools agree on: Receipt No., Completion Time, Initiation Time,
// Details, Transaction Status, Paid In, Withdrawn, Balance, Reason Type, Other Party Info and
// A/C No. Headers are matched loosely, and anything before the header row is skipped, because
// exports can start with lines about the account. TODO(confirm-with-partner): check against an
// anonymised export from the pilot cooperative.

/**
 * Splits CSV text into rows of fields (RFC 4180: quoted fields, doubled quotes, CRLF or LF).
 * Blank lines are kept, as rows with one empty field, so row numbers match the file's lines.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const input = text.replace(/^\uFEFF/, '');
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field === '') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[index + 1] === '\n') index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const blank = (cells: readonly string[]) => cells.every((cell) => cell.trim() === '');

const COLUMNS = {
  receipt: ['receipt no', 'receipt number', 'receipt'],
  completedAt: ['completion time', 'completed time', 'completion date'],
  details: ['details'],
  status: ['transaction status', 'status'],
  paidIn: ['paid in'],
  withdrawn: ['withdrawn', 'paid out', 'withdrawal'],
  otherParty: ['other party info', 'other party'],
  account: ['a/c no', 'a/c number', 'account no', 'account number', 'account'],
} as const;

type Column = keyof typeof COLUMNS;

const normalise = (header: string) =>
  header.toLowerCase().replace(/[.:]/g, '').replace(/\s+/g, ' ').trim();

export interface StatementRow {
  /** The row's line number in the file, counting from 1, for messages. */
  readonly line: number;
  readonly receipt: string;
  readonly completedAt: string;
  readonly details: string;
  readonly status: string;
  readonly paidIn: string;
  readonly withdrawn: string;
  readonly otherParty: string;
  readonly account: string;
}

export class StatementError extends Error {}

/** The statement's transactions. Throws StatementError if no header row is found. */
export function readStatement(text: string): StatementRow[] {
  const rows = parseCsv(text);
  const headerIndex = rows.findIndex((cells) =>
    cells.some((cell) => COLUMNS.receipt.includes(normalise(cell) as never)),
  );
  if (headerIndex === -1) {
    throw new StatementError('No header row with "Receipt No." was found');
  }
  const header = (rows[headerIndex] ?? []).map(normalise);
  const position = Object.fromEntries(
    Object.entries(COLUMNS).map(([name, names]) => [
      name,
      header.findIndex((cell) => (names as readonly string[]).includes(cell)),
    ]),
  ) as Record<Column, number>;
  for (const required of ['receipt', 'completedAt', 'withdrawn', 'otherParty'] as const) {
    if (position[required] === -1) {
      throw new StatementError(`The statement has no "${COLUMNS[required][0]}" column`);
    }
  }
  return rows.slice(headerIndex + 1).flatMap((cells, offset) => {
    if (blank(cells)) return [];
    const cell = (name: Column) =>
      position[name] === -1 ? '' : (cells[position[name]] ?? '').trim();
    return {
      line: headerIndex + offset + 2,
      receipt: cell('receipt'),
      completedAt: cell('completedAt'),
      details: cell('details'),
      status: cell('status'),
      paidIn: cell('paidIn'),
      withdrawn: cell('withdrawn'),
      otherParty: cell('otherParty'),
      account: cell('account'),
    };
  });
}

/** "1,234.50" or "-1,234.50" as cents, or null. */
export function amountCents(value: string): number | null {
  const cleaned = value.replace(/[,\s]/g, '').replace(/^-/, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(cleaned)) return null;
  const [shillings = '0', cents = ''] = cleaned.split('.');
  return Number(shillings) * 100 + Number(cents.padEnd(2, '0'));
}

/**
 * A statement time, read as Kenya time: 2026-12-01 14:03:22, 01-12-2026 14:03, 01/12/2026
 * 14:03:22 or 2026-12-01T14:03:22. Null if it isn't one of these, or isn't a real date.
 */
export function statementTime(value: string): Date | null {
  const ymd = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  const dmy = /^(\d{2})[-/](\d{2})[-/](\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  const parts = ymd
    ? [ymd[1], ymd[2], ymd[3], ymd[4], ymd[5], ymd[6]]
    : dmy
      ? [dmy[3], dmy[2], dmy[1], dmy[4], dmy[5], dmy[6]]
      : null;
  if (!parts) return null;
  const [year, month, day, hour, minute, second = '00'] = parts;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}+03:00`;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  // Rejects dates such as 31 February, which Date would move into March.
  const local = new Date(date.getTime() + 3 * 3600_000).toISOString();
  return local.startsWith(`${year}-${month}-${day}T${hour}:${minute}`) ? date : null;
}

/**
 * The Kenyan phone number in "Other Party Info", such as "254712345678 - JANE DOE", as
 * +254712345678. Null if there isn't one, or if the statement hides some of its digits.
 */
export function otherPartyPhone(value: string): string | null {
  const match = /(?:^|\D)(?:\+?254|0)([17]\d{8})(?:\D|$)/.exec(value);
  return match ? `+254${match[1]}` : null;
}

/** Delivery receipt codes (8 digits, from the delivery SMS) mentioned in a field. */
export function deliveryReceiptCodes(...values: string[]): string[] {
  return [...new Set(values.flatMap((value) => value.match(/(?<!\d)\d{8}(?!\d)/g) ?? []))];
}
