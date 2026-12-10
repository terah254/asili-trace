import { describe, expect, it } from 'vitest';
import {
  amountCents,
  deliveryReceiptCodes,
  otherPartyPhone,
  parseCsv,
  readStatement,
  StatementError,
  statementTime,
} from '../src/statement.js';

// The statement below is made up. Its columns are the ones third-party tools list for the M-Pesa
// business portal's CSV export.

const STATEMENT = [
  'Account Name,Synthetic Farmers Cooperative',
  'Time Period,01-12-2026 - 07-12-2026',
  '',
  'Receipt No.,Completion Time,Initiation Time,Details,Transaction Status,Paid In,Withdrawn,Balance,Reason Type,Other Party Info,A/C No.',
  'SLA1B2C3D4,2026-12-05 10:15:00,2026-12-05 10:14:58,"Business Payment to 254712000001 - SYNTHETIC ONE",Completed,,"-1,250.00","98,750.00",Business Payment to Customer via API,254712000001 - SYNTHETIC ONE,',
].join('\r\n');

describe('parseCsv', () => {
  it('reads quoted fields, doubled quotes and both line endings', () => {
    expect(parseCsv('a,"b,c","d ""e"""\nf,g\r\nh')).toEqual([
      ['a', 'b,c', 'd "e"'],
      ['f', 'g'],
      ['h'],
    ]);
  });

  it('drops a byte-order mark and keeps blank lines, so rows match lines', () => {
    const text = String.fromCharCode(0xfeff) + ['a,b', '', 'c,d', ''].join(String.fromCharCode(10));
    expect(parseCsv(text)).toEqual([['a', 'b'], [''], ['c', 'd']]);
  });
});

describe('readStatement', () => {
  it('skips lines before the header and reads each transaction', () => {
    expect(readStatement(STATEMENT)).toEqual([
      {
        line: 5,
        receipt: 'SLA1B2C3D4',
        completedAt: '2026-12-05 10:15:00',
        details: 'Business Payment to 254712000001 - SYNTHETIC ONE',
        status: 'Completed',
        paidIn: '',
        withdrawn: '-1,250.00',
        otherParty: '254712000001 - SYNTHETIC ONE',
        account: '',
      },
    ]);
  });

  it('matches headers loosely', () => {
    const [row] = readStatement('receipt no,completion time,WITHDRAWN,Other Party Info\nX,t,1,p');
    expect(row).toMatchObject({ receipt: 'X', completedAt: 't', withdrawn: '1', otherParty: 'p' });
  });

  it('refuses a file without the columns it needs', () => {
    expect(() => readStatement('a,b\n1,2')).toThrow(StatementError);
    expect(() => readStatement('Receipt No.,Completion Time\nX,t')).toThrow('"withdrawn" column');
  });
});

describe('statement values', () => {
  it('reads amounts as cents, without floating point', () => {
    expect(amountCents('-1,250.00')).toBe(125_000);
    expect(amountCents('0.1')).toBe(10);
    expect(amountCents('19.99')).toBe(1999);
    expect(amountCents('')).toBeNull();
    expect(amountCents('1.234')).toBeNull();
  });

  it('reads times as Kenya time, in the formats exports use', () => {
    const expected = '2026-12-05T07:15:00.000Z';
    for (const value of [
      '2026-12-05 10:15:00',
      '2026-12-05T10:15:00',
      '05-12-2026 10:15:00',
      '05/12/2026 10:15',
    ]) {
      expect(statementTime(value)?.toISOString()).toBe(expected);
    }
    expect(statementTime('31-02-2026 10:15')).toBeNull();
    expect(statementTime('yesterday')).toBeNull();
  });

  it('finds full Kenyan phone numbers, and ignores hidden ones', () => {
    expect(otherPartyPhone('254712000001 - SYNTHETIC ONE')).toBe('+254712000001');
    expect(otherPartyPhone('0110000001 - SYNTHETIC')).toBe('+254110000001');
    expect(otherPartyPhone('2547******001 - SYNTHETIC')).toBeNull();
    expect(otherPartyPhone('600310 - Synthetic Ltd')).toBeNull();
  });

  it('finds 8-digit delivery receipt codes', () => {
    expect(
      deliveryReceiptCodes('04812345 12345678', 'ref 04812345, 1234567 and 123456789'),
    ).toEqual(['04812345', '12345678']);
  });
});
