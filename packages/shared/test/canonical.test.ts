import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { canonicalJson, hashCanonicalJson, sha256Hex, type JsonValue } from '../src/index.js';

// Copied unchanged from the RFC text, in files so that no tool rewrites their escape sequences.
const readVector = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')) as JsonValue;
const rfcSample = readVector('rfc8785-sample.json');

describe('RFC 8785 test vectors', () => {
  it('serialises the sample object (section 3.2.3)', () => {
    expect(canonicalJson(rfcSample)).toBe(
      String.raw`{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\u000f\nA'B\"\\\\\"/"}`,
    );
  });

  it('produces the expected UTF-8 bytes (section 3.2.4)', () => {
    const expected = `
      7b 22 6c 69 74 65 72 61 6c 73 22 3a 5b 6e 75 6c 6c 2c 74 72
      75 65 2c 66 61 6c 73 65 5d 2c 22 6e 75 6d 62 65 72 73 22 3a
      5b 33 33 33 33 33 33 33 33 33 2e 33 33 33 33 33 33 33 2c 31
      65 2b 33 30 2c 34 2e 35 2c 30 2e 30 30 32 2c 31 65 2d 32 37
      5d 2c 22 73 74 72 69 6e 67 22 3a 22 e2 82 ac 24 5c 75 30 30
      30 66 5c 6e 41 27 42 5c 22 5c 5c 5c 5c 5c 22 2f 22 7d`;

    const bytes = Buffer.from(canonicalJson(rfcSample), 'utf8');
    expect(bytes.toString('hex')).toBe(expected.replace(/\s/g, ''));
  });

  it('sorts property names by UTF-16 code unit (section 3.2.3)', () => {
    const input = readVector('rfc8785-sorting.json');

    // Read the order from the text: parsing it would move the integer-like key "1" to the front.
    const values = [...canonicalJson(input).matchAll(/:"([^"]*)"/g)].map((match) => match[1]);
    expect(values).toEqual([
      'Carriage Return',
      'One',
      'Control',
      'Latin Small Letter O With Diaeresis',
      'Euro Sign',
      'Emoji: Grinning Face',
      'Hebrew Letter Dalet With Dagesh',
    ]);
  });

  // Every finite value in appendix B: IEEE 754 bits, then the expected JSON.
  it.each([
    ['0000000000000000', '0'],
    ['8000000000000000', '0'],
    ['0000000000000001', '5e-324'],
    ['8000000000000001', '-5e-324'],
    ['7fefffffffffffff', '1.7976931348623157e+308'],
    ['ffefffffffffffff', '-1.7976931348623157e+308'],
    ['4340000000000000', '9007199254740992'],
    ['c340000000000000', '-9007199254740992'],
    ['4430000000000000', '295147905179352830000'],
    ['44b52d02c7e14af5', '9.999999999999997e+22'],
    ['44b52d02c7e14af6', '1e+23'],
    ['44b52d02c7e14af7', '1.0000000000000001e+23'],
    ['444b1ae4d6e2ef4e', '999999999999999700000'],
    ['444b1ae4d6e2ef4f', '999999999999999900000'],
    ['444b1ae4d6e2ef50', '1e+21'],
    ['3eb0c6f7a0b5ed8c', '9.999999999999997e-7'],
    ['3eb0c6f7a0b5ed8d', '0.000001'],
    ['41b3de4355555553', '333333333.3333332'],
    ['41b3de4355555554', '333333333.33333325'],
    ['41b3de4355555555', '333333333.3333333'],
    ['41b3de4355555556', '333333333.3333334'],
    ['41b3de4355555557', '333333333.33333343'],
    ['becbf647612f3696', '-0.0000033333333333333333'],
    ['43143ff3c1cb0959', '1424953923781206.2'],
  ])('serialises %s as %s (appendix B)', (bits, expected) => {
    expect(canonicalJson(Buffer.from(bits, 'hex').readDoubleBE())).toBe(expected);
  });

  it.each([
    ['NaN', '7fffffffffffffff'],
    ['Infinity', '7ff0000000000000'],
  ])('rejects %s (appendix B)', (_name, bits) => {
    expect(() => canonicalJson(Buffer.from(bits, 'hex').readDoubleBE())).toThrow();
  });
});

describe('canonicalJson', () => {
  it('gives the same result for any property order, at every depth', () => {
    const a = { b: [{ d: 1, c: 2 }], a: 'x' };
    const b = { a: 'x', b: [{ c: 2, d: 1 }] };

    expect(canonicalJson(a)).toBe('{"a":"x","b":[{"c":2,"d":1}]}');
    expect(hashCanonicalJson(a)).toBe(hashCanonicalJson(b));
  });

  it('keeps array order', () => {
    expect(hashCanonicalJson([1, 2])).not.toBe(hashCanonicalJson([2, 1]));
  });

  it('rejects lone surrogates', () => {
    expect(() => canonicalJson({ name: '\ud800' })).toThrow('Lone surrogate');
  });

  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['an undefined property', { a: undefined }],
    ['a function', { a: () => 1 }],
    ['a symbol', { a: Symbol('a') }],
    ['a bigint', { a: 1n }],
    ['a Date', { a: new Date(0) }],
    ['a Map', new Map([['a', 1]])],
    ['an array with a hole', new Array(1)],
  ])('rejects %s instead of dropping or converting it', (_name, value) => {
    expect(() => canonicalJson(value as JsonValue)).toThrow(TypeError);
  });

  it('rejects circular references but allows repeated ones', () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;
    const repeated = { a: 1 };

    expect(() => canonicalJson(circular as JsonValue)).toThrow('circular');
    expect(canonicalJson([repeated, repeated])).toBe('[{"a":1},{"a":1}]');
  });
});

describe('sha256Hex', () => {
  // Well-known SHA-256 values for the empty string and "abc".
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ])('hashes %j', (input, expected) => {
    expect(sha256Hex(input)).toBe(expected);
    expect(sha256Hex(Buffer.from(input))).toBe(expected);
  });
});
