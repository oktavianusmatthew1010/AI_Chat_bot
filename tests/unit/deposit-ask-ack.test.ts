import { describe, it, expect } from 'vitest';
import { isBareAck, depositAskAckReply } from '../../src/pipeline/stages/conversation.js';

// #78827 (LUCKON): "Ok po" after the deposit ask → the wait line, nothing else asked.
describe('isBareAck', () => {
  it.each(['Ok po', 'ok', 'okay po', 'sige po', 'cge', 'noted po', 'wait lang po', 'saglit lang', 'ok po salamat', 'ok po wait lang', 'sige po send ko mamaya', 'Ok po 🙏'])('%j is an acknowledgement', (t) => {
    expect(isBareAck(t)).toBe(true);
  });
  it.each(['juan123', 'ok wala akong receipt', 'ok po pero hindi pa pumasok', 'po', 'ok po juan123', 'paano po', 'ok how long?', ''])('%j is not', (t) => {
    expect(isBareAck(t)).toBe(false);
  });
});
describe('depositAskAckReply', () => {
  it('is the owner template', () => {
    expect(depositAskAckReply('en', false)).toBe("Alright po! We'll wait for you to provide your username and deposit transaction screenshot so we can check your deposit. 😊");
    expect(depositAskAckReply('en', true)).not.toMatch(/username/);
    expect(depositAskAckReply('tl', false)).toMatch(/username at screenshot/);
    for (const l of ['en', 'tl']) for (const u of [true, false]) expect(depositAskAckReply(l, u)).not.toMatch(/bank\s*book|profile/i);
  });
});
