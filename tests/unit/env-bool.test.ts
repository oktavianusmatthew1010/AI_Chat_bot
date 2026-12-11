import { expect, test } from 'vitest';
import { z } from 'zod';

// Mirror of the zBool parser in src/config/env.ts. Guards against the
// z.coerce.boolean() footgun where the STRING "false" coerces to true.
const zBool = z.preprocess((v) => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());
  return false;
}, z.boolean());

test('"false" is false (the footgun this guards against)', () => {
  expect(zBool.parse('false')).toBe(false);
});
test('"0" / "" / "no" / "off" are false', () => {
  for (const v of ['0', '', 'no', 'off', 'False ', 'OFF']) expect(zBool.parse(v)).toBe(false);
});
test('"true" / "1" / "yes" / "on" are true', () => {
  for (const v of ['true', '1', 'yes', 'on', 'TRUE', ' True ']) expect(zBool.parse(v)).toBe(true);
});
test('real booleans pass through', () => {
  expect(zBool.parse(true)).toBe(true);
  expect(zBool.parse(false)).toBe(false);
});
