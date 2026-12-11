// Reopened ReqAI TKT-0507 (re-test #92445): "bakit hindi pumasok ang pera sa account ko" names no kind → deposit or withdrawal?
import { expect, test } from 'vitest';
import { asksWhereMoneyNoKind } from '../../src/pipeline/stages/conversation.js';

test('money that did not arrive, kind not said → the kind question', () => {
  for (const t of ['Morning bakit hindi pumasok ang pera sa account ko', 'bakit hindi pa pumasok ang pera sa account ko', 'my money has not arrived yet']) expect(asksWhereMoneyNoKind(t), t).toBe(true);
});
test('a named kind (or cash in / GCash / sent) keeps its flow', () => {
  for (const t of ['hindi pumasok ang deposit ko', 'hindi pa dumating ang withdrawal ko', 'Bakit hindi pumasok g cash sent ko', 'Di pumasok Yung cash.in q']) expect(asksWhereMoneyNoKind(t), t).toBe(false);
});
