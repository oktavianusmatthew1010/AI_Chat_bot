// ReqAI batch 2026-11-05 #7: TKT-0845 (bare "may concern ako"), TKT-0846 ("HOY").
import { describe, it, expect } from 'vitest';
import { bareConcernStatement, CONCERN_DETAILS_ASK, bareCallOut, CALL_OUT_REPLY, bareHelpRequest } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0845 a concern announced with nothing about it → details ask', () => {
  it('matches the bare statement (also the fancy-font one once normalised)', () => {
    for (const t of ['may concern ako', '𝚖𝚊𝚢 𝚌𝚘𝚗𝚌𝚎𝚛𝚗 𝚊𝚔𝚘'.normalize('NFKC'), 'I have a concern', 'hi may concern po ako', 'may problema po ako', 'meron akong tanong', 'may tanong lang po', 'I have a question', 'may concern po ako ulit']) {
      expect(bareConcernStatement(t), t).toBe(true);
    }
  });
  it('leaves a concern that names its topic to the normal flow', () => {
    for (const t of ['may concern ako sa deposit', 'may concern ko about s 600 n hnd pumasok s gcash ko', 'may tanong ako paano mag deposit', 'concern ko', 'hoy', 'pa help po']) {
      expect(bareConcernStatement(t), t).toBe(false);
    }
  });
  it('uses the requester wording', () => {
    expect(CONCERN_DETAILS_ASK.en).toBe('May I kindly ask you to share more details about your concern so I can better understand your situation and provide the appropriate assistance?');
    expect(CONCERN_DETAILS_ASK.tl).toMatch(/detalye.*concern/);
  });
  it('does not change the bare help ask', () => {
    expect(bareHelpRequest('pa help po')).toBe(true);
    expect(bareHelpRequest('may concern ako')).toBe(false);
  });
});

describe('TKT-0846 "HOY" alone → polite greeting + concern ask', () => {
  it('matches a call-out, not a call-out with a concern or an insult', () => {
    for (const t of ['Hoy', 'HOY', 'hoy!!', 'uy', 'oii po', 'psst', 'hoy admin', 'hoy nandyan ba']) expect(bareCallOut(t), t).toBe(true);
    for (const t of ['hoy bakit di pa pumasok', 'uy salamat', 'Hoy gago', 'hello']) expect(bareCallOut(t), t).toBe(false);
  });
  it('uses the requester wording and never echoes "Hoy"', () => {
    expect(CALL_OUT_REPLY.en).toBe('Hello! How may I assist you today? May I kindly ask what concern you would like us to help you with?');
    expect(CALL_OUT_REPLY.tl).not.toMatch(/hoy/i);
  });
});
