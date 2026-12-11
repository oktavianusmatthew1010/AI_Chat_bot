import { describe, it, expect } from 'vitest';
import { categoriesForIntents, ARCHIVE_CATEGORIES } from '../../src/admin/archive.js';

describe('categoriesForIntents', () => {
  it('maps intents to categories', () => {
    expect(categoriesForIntents(['deposit_not_credited', 'greeting'])).toEqual(['deposit']);
    expect(categoriesForIntents(['otp_not_received', 'spin_wheel_pending'])).toEqual(['account', 'promotion']);
    expect(categoriesForIntents(['greeting', 'other', 'conversation_recall'])).toEqual([]);
  });
  it('no intent is in two categories', () => {
    const all = Object.values(ARCHIVE_CATEGORIES).flatMap((c) => c.intents);
    expect(new Set(all).size).toBe(all.length);
  });
});
