import { expect, test } from 'vitest';
import { assistantMetaRoute } from '../../src/pipeline/stages/assistant-meta.js';

const OFF = 'Mohon maaf, layanan chat dengan tim CS sedang tidak tersedia saat ini.';

// RRFX chat 4244 (2026-12-13).
test('customer prefers the AI over the CS team', () => {
  for (const q of ['saya tidak mau team cs, saya mau sama AI', 'gak mau sama admin', 'mau sama AI aja', 'pake ai aja', "I don't want a human"]) {
    expect(assistantMetaRoute(q), q).toBe('wants_ai');
  }
  expect(assistantMetaRoute('tidak mau', OFF)).toBe('wants_ai');
});

test('a bare "tidak mau" without a CS offer before it is left alone', () => {
  expect(assistantMetaRoute('tidak mau', 'Apakah Anda ingin melihat jadwal Forex?')).toBeNull();
  expect(assistantMetaRoute('tidak mau')).toBeNull();
});

test('asks what the assistant can do', () => {
  for (const q of ['gimana cara kamu bantu', 'kamu bisa apa saja?', 'bisa bantu apa aja', 'what can you do?']) expect(assistantMetaRoute(q), q).toBe('capability');
});

test('ordinary and human-wanted questions are not matched', () => {
  for (const q of ['hari ini ada market', 'cara daftar gimana', 'saya mau bicara dengan CS', 'apakah sudah ada ijin', 'cara deposit gimana kak']) {
    expect(assistantMetaRoute(q, OFF), q).toBeNull();
  }
});
