// ReqAI TKT-0501 / #90963 (PROPH): "Ibalek nyo ung 100 na ipinasok ko sa laro" with no reason → ask what happened.
import { expect, test } from 'vitest';
import { asksStakeReturn } from '../../src/pipeline/stages/conversation.js';

test('give back the money put into the game, no reason given', () => {
  for (const t of ['Ibalek nyo ung 100 na ipanasok ko salaro', 'EBAlek nyo ung 100 na ipinasoknko salaro', 'IBALIK NYO YUNG 100 KO KAKA DEPOSIT KO LANG'])
    expect(asksStakeReturn(t), t).toBe(true);
});

test('a reason keeps its own flow; stop-playing goes to the risk gate', () => {
  for (const t of ['Hindipo pomasok ung 100 na pinasok ko sa games', 'ibalik nyo yung 500 nawala habang naglalaro', 'pa refund ng 200 deposit ko hindi pumasok',
    "I want a refund of my 2000 deposit, I don't want to play anymore.", 'Ibalik nyo nalang yung pera sa acc ko.'])
    expect(asksStakeReturn(t), t).toBe(false);
});
