import { describe, it, expect } from 'vitest';
import { asksForAgent, relatedSuggestions, topicWords } from '../../src/lib/chat-buttons.js';
import type { MenuNode } from '../../src/lib/quick-menu.js';

const MENU: MenuNode[] = [
  { label: 'Deposit', subs: [
    { label: 'Cara Deposit', text: 'Bagaimana cara deposit?' },
    { label: 'Minimal Deposit', text: 'Berapa minimal deposit?' },
    { label: 'Deposit Belum Masuk', text: 'Saya sudah deposit tapi saldo belum masuk.' },
    { label: 'Metode', text: 'Metode pembayaran apa saja yang tersedia?' },
  ] },
  { label: 'Penarikan', subs: [
    { label: 'Cara Withdraw', text: 'Bagaimana cara withdraw?' },
    { label: 'Minimal Withdraw', text: 'Berapa minimal withdraw?' },
  ] },
  { label: 'Akun', subs: [
    { label: 'Lupa Password', text: 'Saya lupa password, bagaimana?' },
    { label: 'Cara Daftar', text: 'Bagaimana cara mendaftar?' },
  ] },
];
const fixed = () => 0.42;

describe('relatedSuggestions', () => {
  it('deposit question → only deposit buttons, never the one just asked', () => {
    const r = relatedSuggestions(MENU, 'Bagaimana cara deposit?', 3, fixed);
    expect(r.related).toBe(true);
    expect(r.items).toHaveLength(3);
    for (const n of r.items) expect(MENU[0]!.subs).toContain(n);
    expect(r.items.map((n) => n.label)).not.toContain('Cara Deposit');
  });
  it('matches word forms (bayar ↔ pembayaran) and free text', () => {
    expect(relatedSuggestions(MENU, 'kak depositnya kok belum masuk ya', 2, fixed).items.every((n) => MENU[0]!.subs!.includes(n))).toBe(true);
    expect(relatedSuggestions(MENU, 'mau wd gimana', 5, fixed).related).toBe(false); // "wd" is not a menu word → random
    expect(relatedSuggestions(MENU, 'withdraw saya lama', 5, fixed).items.every((n) => MENU[1]!.subs!.includes(n))).toBe(true);
    expect(relatedSuggestions(MENU, 'saya lupa passwordnya', 3, fixed).items[0]!.label).toBe('Lupa Password');
  });
  it('a tapped menu question keeps its own topic', () => {
    const r = relatedSuggestions(MENU, 'Saya lupa password, bagaimana?', 3, fixed);
    expect(r.related).toBe(true);
    expect(r.items.map((n) => n.label)).toEqual(['Cara Daftar']);
  });
  it('no topic → random questions from the whole menu', () => {
    const r = relatedSuggestions(MENU, 'halo kak', 3, fixed);
    expect(r.related).toBe(false);
    expect(r.items).toHaveLength(3);
  });
  it('stopwords alone never pick a topic', () => {
    expect(topicWords('Bagaimana cara saya bisa?')).toEqual([]);
  });
});

describe('asksForAgent', () => {
  it.each([
    'mau bicara dengan cs', 'saya ingin ngobrol sama admin', 'tolong hubungkan saya ke agen', 'minta live chat dong',
    'live agent', 'CS', 'admin dong', 'pengen ngomong sama orang asli', 'can I talk to a human', 'I need a live agent please',
    'sambungkan ke customer service',
  ])('yes: %s', (t) => expect(asksForAgent(t)).toBe(true));
  it.each([
    'berapa biaya admin?', 'saya mau jadi agen', 'bagaimana cara deposit', 'apa itu akun demo', 'saya sudah transfer ke admin bank', '',
  ])('no: %s', (t) => expect(asksForAgent(t)).toBe(false));
});
