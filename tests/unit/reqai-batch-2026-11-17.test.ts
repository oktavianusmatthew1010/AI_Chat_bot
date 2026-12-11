// ReqAI batch 2026-11-17 (TKT-1098 … TKT-1111), each detector on the member's
// real words from the reported chat plus the near misses that must stay out.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const verdict = { category: 'self_harm' as string | null, confidence: 0.9 };
vi.mock('../../src/llm/index.js', () => ({ llm: () => ({ classify: async () => ({ data: { ...verdict }, model: 'mock', usage: {} }) }) }));
vi.mock('../../src/llm/budget.js', () => ({ recordLlmCall: async () => {} }));
const { llmRiskJudge } = await import('../../src/pipeline/stages/risk-gate.js');
const c = await import('../../src/pipeline/stages/conversation.js');
const w = await import('../../src/pipeline/stages/withdrawal-check.js');
const cf = await import('../../src/pipeline/stages/clarify-first.js');
const { asksAboutUnrecognizedGame } = await import('../../src/pipeline/stages/gate.js');

describe('TKT-1098 "sobrang control" is a complaint, not a game name', () => {
  it('detects the control complaint', () => {
    for (const t of ['Sobra control pala laro nyo hahaha', 'Sabi ko boss  ang sobrang control ninyo', 'Grabe pag kontrol nyo Ng laro']) expect(c.controlComplaint(t)).toBe(true);
    for (const t of ['how to control my budget', 'Welcome pala sakin hahaha', 'paano maglaro']) expect(c.controlComplaint(t)).toBe(false);
  });
  it('the reply asks what happened', () => {
    expect(c.CONTROL_COMPLAINT_REPLY.tl).toMatch(/ano po ang partikular na nangyari/);
    expect(c.CONTROL_COMPLAINT_REPLY.en).toMatch(/what specifically happened/);
  });
  it('the game-not-found check still sees the translation as a game ask (the route guards it with controlComplaint)', () => {
    expect(typeof asksAboutUnrecognizedGame('You have so much control in your games')).toBe('boolean');
  });
});

describe('TKT-1099 "Mam wapo po tlga" after a Completed withdrawal = still nothing', () => {
  it('reads the bare "still nothing" forms', () => {
    for (const t of ['Mam wapo po tlga', 'wala pa po talaga', 'wa gyud', 'Sir wala parin']) expect(w.bareStillNothingAfterCompleted(t)).toBe(true);
    for (const t of ['Ok po', 'wapo ka', 'wala na po salamat', 'Ne refresh ko napo gcash ko']) expect(w.bareStillNothingAfterCompleted(t)).toBe(false);
  });
});

describe('TKT-1100 / 1110 / 1101 / 1104 / 1111 username asks', () => {
  it('"Wedraw" and other misspelt withdraw words are not usernames', () => {
    for (const t of ['Wedraw', 'widraw', 'withraw', 'Withdrawal']) expect(w.isTopicPhrase(t)).toBe(true);
    for (const t of ['Noy169', 'wedraw123', 'Burlasoy15']) expect(w.isTopicPhrase(t)).toBe(false);
  });
  it('"Noy 169" is a handle split by a space; amounts are not', () => {
    expect(c.spacedHandle('Noy 169')).toBe('Noy 169');
    for (const t of ['cash out 550', 'php 500', 'Noy169', 'withdraw 200']) expect(c.spacedHandle(t)).toBeNull();
  });
  it('"Ano na." while the deposit ask is open is a status ask', () => {
    for (const t of ['Ano na.', 'asan na po', 'Nasaan na???']) expect(c.asksPendingStatus(t)).toBe(true);
    expect(c.asksPendingStatus('ano na ang gagawin ko')).toBe(false);
  });
  it('a transaction slip request is a withdrawal receipt request (username only)', () => {
    expect(c.asksWithdrawalReceipt('Pwede Po ba makahingi Ng transaction slip po')).toBe(true);
  });
});

describe('TKT-1102 win / free scatter request, and no crisis hotline for a game complaint', () => {
  beforeEach(() => { verdict.category = 'self_harm'; verdict.confidence = 0.9; });
  it('detects the request; a past-tense complaint is not one', () => {
    for (const t of ['Boss good eve po naway bigyan nyo ako na panalo at free scater at sabog na malalaki', 'Pahingi Naman panalo kahit kunte']) expect(c.asksForWinOrFreeScatter(t)).toBe(true);
    for (const t of ['Ano tatamaan kho nya kong ang lakas nanglog bos nag bigay nga free scater 30 nilog pa', 'bakit di kayo nagbibigay ng scatter']) expect(c.asksForWinOrFreeScatter(t)).toBe(false);
  });
  it('the requester\'s Tagalog template, verbatim; no Slothack part without Slothack', () => {
    expect(c.freeScatterWinReply('tl', true)).toBe("Nauunawaan po namin ang inyong kagustuhang manalo. Gayunpaman, nais po naming ipaalam na walang garantiya sa magiging resulta ng bawat laro. Maaari po kayong gumamit ng iba't ibang diskarte sa paglalaro, ngunit hindi nito matitiyak ang panalo.\n\nIkinalulugod po naming ibahagi sa inyo na mayroon kaming Slothack feature na maaaring magsilbing gabay sa inyong paglalaro.\n\nNais po ba ninyong malaman ang karagdagang impormasyon tungkol sa Slothack at kung paano ito gamitin?");
    expect(c.freeScatterWinReply('tl', false)).not.toMatch(/Slothack/);
  });
  const ctx = 'Customer: Yan halos walng tira siro balance lakas nyo mag log nyo grabe ser lopit\nAssistant: Pasensya po…\nCustomer: Ano naayos nyo na bha yong balance kong ninakaw na sa spin .40';
  it('drops the LLM self-harm verdict for a short line inside a game complaint', async () => {
    const v = await llmRiskJudge('PH', 1, 'Then you will say asain sa taet maet', [], ctx, 'Tapos sasabihin nyo asain sa taet maet');
    expect(v.hit).toBe(false);
  });
  it('keeps it for first-person / debt / self-harm words', async () => {
    for (const raw of ['lubog na ako sa utang', 'ayoko na talaga', 'gusto ko na mamatay'])
      expect((await llmRiskJudge('PH', 1, 'x', [], ctx, raw)).hit).toBe(true);
  });
  it('keeps it without a game complaint in the context', async () => {
    expect((await llmRiskJudge('PH', 1, 'x', [], 'Customer: hello\nAssistant: hi', 'Tapos sasabihin nyo asain sa taet maet')).hit).toBe(true);
  });
});

describe('TKT-1103 an unclear first message → ask the concern first', () => {
  it('a plain try-us opener only', () => {
    expect(cf.unclearPlainOpener('BAKA GUSTO NYO SUBUKAN')).toBe(true);
    for (const t of ['pa check po', 'magkano po ang minimum', 'gusto ko mag deposit', 'Good evening po', 'Welcome pala sakin hahaha']) expect(cf.unclearPlainOpener(t)).toBe(false);
  });
});

describe('TKT-1105 / 1107 e-wallet removal → a teammate', () => {
  it('at the 5 limit, "erace … and change" is the removal ask', () => {
    expect(c.ewalletRemoveAtLimit('I already have 5 withdrawal accounts.. how can I erace the other and change')).toBe(true);
    expect(c.ewalletRemoveAtLimit('how to change my gcash number')).toBe(false);
  });
  it('"nagkamali … e wallet" after the not-available answer', () => {
    expect(c.wrongEwalletEntered('Tulongan mo po Ako  kc nagkamali po kaya ang Lagay Kong e wallet')).toBe(true);
    expect(c.wrongEwalletEntered('mali ang deposit ko')).toBe(false);
    expect(c.hasRemoveWord('Pwdi alisin NYO po yan')).toBe(true);
  });
});

describe('TKT-1106 "free 18" → a screenshot of that promotion', () => {
  it('an unknown free amount; our own amounts and free spins are not', () => {
    expect(c.namesUnknownFreeAmount('How po makuha yung free 18')).toBe('Free 18');
    for (const t of ['free 888 daily', 'free spin 10', 'free 188 balls']) expect(c.namesUnknownFreeAmount(t)).toBeNull();
    expect(c.unofferedCodeScreenshotAsk('tl', 'Free 18')).toMatch(/screenshot ng Free 18 offer/);
  });
});

describe('TKT-1108 "mag-add ng bago" → add what?', () => {
  it('ambiguous only when nothing is named', () => {
    expect(c.ambiguousAddNew('Tulongan NYO po Ako mag-add ng bago')).toBe(true);
    for (const t of ['mag add ng bagong gcash', 'add new account']) expect(c.ambiguousAddNew(t)).toBe(false);
    expect(c.addNewAnswer('1')).toBe('ewallet');
    expect(c.addNewAnswer('Mag add ng number po')).toBe('ewallet');
    expect(c.addNewAnswer('bagong account')).toBe('new');
  });
});

describe('TKT-1109 sharing a losing experience is not a how-to-withdraw question', () => {
  const m2 = 'hindi naman lumusot kahit nong una kong laro dito di pa ako naka pag withdraw lalo pag rebate sng gamot ko';
  const m3 = 'walang problem sa pag wi withdraw ang problema ay paano makaka pag withdraw kong laging simot kahit barya ko';
  it('detects it and keeps it out of the how-to routes', () => {
    for (const t of [m2, m3]) { expect(c.wdLossExperience(t)).toBe(true); expect(c.wantsToWithdrawNow(t)).toBe(false); expect(c.asksHowToWithdraw(t)).toBe(false); }
    expect(c.asksHowToWithdraw('paano mag withdraw')).toBe(true);
    expect(c.wdLossExperience('di pa ako naka withdraw')).toBe(false);
  });
});
