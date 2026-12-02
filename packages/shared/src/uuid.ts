/**
 * Creates a UUIDv7 (RFC 9562) from the current time and 10 random bytes. The field app uses it to
 * name records before they reach the server, because Expo's `randomUUID` only makes version 4.
 * Pass bytes from a cryptographically secure source.
 */
export function uuidv7(random: Uint8Array, now: number = Date.now()): string {
  if (random.length < 10) throw new RangeError('uuidv7 needs at least 10 random bytes');
  if (!Number.isSafeInteger(now) || now < 0 || now >= 2 ** 48) {
    throw new RangeError('The time must fit in 48 bits of milliseconds');
  }

  const bytes = new Uint8Array(16);
  // 48-bit big-endian timestamp.
  for (let index = 0; index < 6; index += 1) {
    bytes[index] = Math.floor(now / 2 ** (8 * (5 - index))) % 256;
  }
  bytes.set(random.subarray(0, 10), 6);
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f); // Version 7.
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f); // Variant 10.

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
