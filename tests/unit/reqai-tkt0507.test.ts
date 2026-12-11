// ReqAI TKT-0507 / #86446 (ROLLPH): "Hindi yong deposito ..Yung withdrwal" while the deposit flow is open → the withdrawal.
import { expect, test } from 'vitest';
import { switchesMoneyKind } from '../../src/pipeline/stages/conversation.js';

test('one kind named and the other rejected switches', () => {
  expect(switchesMoneyKind('Hindi yong deposito ..Yung withdrwal', 'deposit_not_credited')).toBe('withdraw');
  expect(switchesMoneyKind('hindi deposit, withdrawal po', 'deposit_not_credited')).toBe('withdraw');
  expect(switchesMoneyKind('hindi withdrawal, deposit po', 'withdrawal_delayed')).toBe('deposit');
});
test('both named without rejecting one does not', () => {
  expect(switchesMoneyKind('deposit and withdrawal both not working', 'deposit_not_credited')).toBeNull();
  expect(switchesMoneyKind('hindi pumasok deposit ko, withdrawal ko rin', 'deposit_not_credited')).toBeNull();
});
