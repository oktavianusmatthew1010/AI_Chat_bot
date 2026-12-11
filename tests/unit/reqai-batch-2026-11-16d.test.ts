// ReqAI TKT-1094/1095 (#156612): "Redemption code" → the OTP-or-Secret-Code question; it names the Secret Code.
import { describe, it, expect } from 'vitest';
import { ambiguousCodeAsk, bareCodeMention } from '../../src/pipeline/stages/conversation.js';

describe('TKT-1094/1095 "Redemption code" is the Secret Code', () => {
  it('no "which code?" question for redeem / redem / redemption', () => {
    for (const t of ['Redemption code', 'redem code po', 'reedem code', 'Redeem code']) expect(ambiguousCodeAsk(t)).toBe(false);
    expect(ambiguousCodeAsk('yung code po pano makuha')).toBe(true); // still ambiguous
  });
  it('goes to the Secret Code screenshot ask', () => {
    for (const t of ['Redemption code', 'redem code po', 'reedem code', 'hi po redeem code sana', 'Redeem cude']) expect(bareCodeMention(t)).toBe('secret');
    expect(bareCodeMention('free code')).toBe('free');
  });
});
