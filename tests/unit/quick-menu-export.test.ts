import { describe, it, expect } from 'vitest';
import { flattenMenu } from '../../src/admin/quick-menu-export.js';

describe('flattenMenu', () => {
  it('one row per button with topic / sub-topic, icons from the top level', () => {
    const rows = flattenMenu([
      { label: 'Deposit', icon: '💳', subs: [
        { label: 'Cara Deposit', text: 'Bagaimana cara deposit?' },
        { label: 'Promo', subs: [{ label: 'Bonus %', text: 'Berapa bonus deposit?' }] },
      ] },
      { label: 'Live Agent', text: 'Saya mau bicara dengan CS' },
    ], 'OPT — semua brand', 'Menu market');
    expect(rows.map((r) => [r.no, r.topic, r.subTopic, r.button, r.question, r.icon])).toEqual([
      [1, 'Deposit', '', 'Cara Deposit', 'Bagaimana cara deposit?', '💳'],
      [2, 'Deposit', 'Promo', 'Bonus %', 'Berapa bonus deposit?', '💳'],
      [3, 'Live Agent', '', 'Live Agent', 'Saya mau bicara dengan CS', ''],
    ]);
  });
});
