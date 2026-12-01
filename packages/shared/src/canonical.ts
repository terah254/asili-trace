import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import canonicalize from 'canonicalize';

export type JsonValue =
  null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/**
 * Serialises a JSON value with the RFC 8785 JSON Canonicalization Scheme (JCS).
 *
 * The `canonicalize` library copies `JSON.stringify`: it drops `undefined` and calls `toJSON()`.
 * That could make two different inputs hash the same, so anything that isn't plain JSON is
 * rejected first. The library itself rejects NaN, Infinity and lone surrogates.
 */
export function canonicalJson(value: JsonValue): string {
  assertPlainJson(value, '$', new Set());
  const result = canonicalize(value);
  if (result === undefined) throw new TypeError('Value cannot be represented as JSON');
  return result;
}

/** SHA-256 as lowercase hex. Strings are hashed as UTF-8. */
export function sha256Hex(data: string | Uint8Array): string {
  return bytesToHex(sha256(typeof data === 'string' ? utf8ToBytes(data) : data));
}

/** SHA-256 of the RFC 8785 form of a JSON value, as lowercase hex. */
export function hashCanonicalJson(value: JsonValue): string {
  return sha256Hex(canonicalJson(value));
}

function assertPlainJson(value: unknown, path: string, ancestors: Set<object>): void {
  switch (typeof value) {
    case 'string':
    case 'boolean':
    case 'number':
      return;
    case 'object':
      break;
    default:
      throw new TypeError(`${path} is not a JSON value (${typeof value})`);
  }
  if (value === null) return;
  if (ancestors.has(value)) throw new TypeError(`${path} is a circular reference`);

  ancestors.add(value);
  if (Array.isArray(value)) {
    // Array.from turns holes into undefined, so they are rejected too.
    Array.from(value).forEach((item, index) =>
      assertPlainJson(item, `${path}[${index}]`, ancestors),
    );
  } else {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError(`${path} is not a plain object`);
    }
    for (const [key, item] of Object.entries(value)) {
      assertPlainJson(item, `${path}.${key}`, ancestors);
    }
  }
  ancestors.delete(value);
}
