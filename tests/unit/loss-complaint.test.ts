import { describe, expect, test } from 'vitest';
import { isLossComplaint } from '../../src/pipeline/stages/gate.js';

// Owner report 2026-09-24: "i keeping lose" / "i always lose" missed the
// detector and never got the approved loss-complaint reply.
test.each([
  'i keeping lose',
  'i always lose',
  'i keep lose',
  'I keep losing every time I play',
  'i lost',
  'i just lost 500',
  'i lose again',
  'im always losing',
  "i'm losing",
  'always losing here',
  'keeps losing',
  'natalo na naman ako',
])('detects loss complaint: %s', (msg) => {
  expect(isLossComplaint(msg)).toBe(true);
});

test.each([
  'i lost my password',
  'i lost my account',
  'i keep losing connection',
  'i always lose the connection',
  'if i lose, do i get cashback?',
  'what if i lose the bet',
  'hello',
  'can i withdraw',
])('not a loss complaint: %s', (msg) => {
  expect(isLossComplaint(msg)).toBe(false);
});

// Owner report 2026-10-28 (#83659 BAYPH) and the same miss in older prod chats:
// a prefix glued to the word ("Unlideadspin", "singkunat"), a misspelling
// ("deedspin") or the deposit "played away fast" read as a deposit problem.
test.each([
  'Unlideadspin putang Ina sinaglit lang deposit ko',
  'Putang Ina nyo singkunat ng puke ng nanay nyo site nyo',
  'halos deedspin lalo na malaki taya',
  'Ang 50 spin na walang panalo normal ba yung pagnanakaw',
  'Putang Ina nyo halos Wala Kong nakuha panalo sa deposit ko talagang unlideadspin',
  'naubos agad pera ko',
  'kinain lang ng laro yung deposit ko',
  'lakas nyo kumuha ng pera ubos bolsa',
  'deposit ko naubos agad',
  'the game ate my deposit',
  'my deposit was gone in minutes',
])('detects loss complaint (#83659): %s', (msg) => {
  expect(isLossComplaint(msg)).toBe(true);
});

test.each([
  'nawala yung deposit ko',
  'hindi pumasok deposit ko',
  'my deposit is gone',
  'saan napunta ang deposit ko',
  'Hindi na binalik yung deposit ko',
  'ibalik nyo pera ko',
  'pending pa deposit ko',
])('a missing deposit is not a loss vent: %s', (msg) => {
  expect(isLossComplaint(msg)).toBe(false);
});

test('"Unlideadspin" is a fairness vent; a long curse with no topic is topicless', async () => {
  const { isFairnessVent, isTopiclessInsult } = await import('../../src/pipeline/stages/gate.js');
  expect(isFairnessVent('Unlideadspin putang Ina sinaglit lang deposit ko')).toBe(true);
  expect(isFairnessVent('puro deedspin')).toBe(true);
  expect(isFairnessVent('dead end ang support nyo')).toBe(false);
  expect(isTopiclessInsult('Sa operator nito ngayon putang Ina mo kupal ka pakisabi sa mga magulang mo mga putang Ina nila Kasi nag anak Sila Ng kagaya mong puta')).toBe(true);
  expect(isTopiclessInsult('Putanginaaa ibalik nyooo deposit ko')).toBe(false);
});

// Owner 2026-10-28 (staging #2686): "where is my money ???????" → ask deposit or withdrawal first.
describe('asksWhereMoneyNoKind / moneyKindAnswer', () => {
  test.each(['where is my money ???????', 'Where is my money', 'my money is gone', 'Ano Ng yare nasan na pera ko', 'Ibalik nyo pera ko!', 'Bakit nawala ang pera ko'])(
    'asks which: %s', async (msg) => {
      const { asksWhereMoneyNoKind } = await import('../../src/pipeline/stages/conversation.js');
      expect(asksWhereMoneyNoKind(msg)).toBe(true);
    });
  test.each([
    'where is my deposit?', 'nasaan na withdrawal ko', 'bal ko 2000 nag withraw ako nawala Ang pera 2000',
    'hindi po pumasok ang isa sa mga deposito ko wala na po yung pera sa gcash ko',
    'Bakit nawala pera ko? Naglaro ako ng tong its go', 'nawala yung pera ko habang nag lalaro', 'how do I deposit money?',
  ])('already says which (or not money gone): %s', async (msg) => {
    const { asksWhereMoneyNoKind } = await import('../../src/pipeline/stages/conversation.js');
    expect(asksWhereMoneyNoKind(msg)).toBe(false);
  });
  test('answers', async () => {
    const { moneyKindAnswer } = await import('../../src/pipeline/stages/conversation.js');
    expect(moneyKindAnswer('deposit')).toBe('deposit');
    expect(moneyKindAnswer('cash in po')).toBe('deposit');
    expect(moneyKindAnswer('withdrawal')).toBe('withdraw');
    expect(moneyKindAnswer('wd po')).toBe('withdraw');
    expect(moneyKindAnswer('nag withdraw ako')).toBe('withdraw');
    expect(moneyKindAnswer('yes please')).toBeNull();
    expect(moneyKindAnswer('both deposit and withdrawal')).toBeNull();
  });
});

// Owner 2026-10-28 (#85069): a bare topic word → probe first.
describe('bareMoneyTopic', () => {
  test.each([['Pang deposito po', 'deposit'], ['for deposit', 'deposit'], ['Deposit', 'deposit'], ['cash in po', 'deposit'], ['Sa withdrawal', 'withdraw'], ['withdrawal', 'withdraw'], ['WD po', 'withdraw']])(
    '%s → %s', async (msg, kind) => {
      const { bareMoneyTopic } = await import('../../src/pipeline/stages/conversation.js');
      expect(bareMoneyTopic(msg)).toBe(kind);
    });
  test.each(['My deposit', 'deposit ko', 'Deposit problem', 'how to deposit', 'deposit not credited', 'my withdrawal issue'])('not bare: %s', async (msg) => {
    const { bareMoneyTopic } = await import('../../src/pipeline/stages/conversation.js');
    expect(bareMoneyTopic(msg)).toBeNull();
  });
});

// Owner 2026-10-28 (#84562): "free balls" (plural) is a known promo, and its result complaint is recognised.
describe('Free Balls', () => {
  test('a plural promo name is known, never "a promo we don\'t have"', async () => {
    const { unknownNamedPromo } = await import('../../src/pipeline/stages/gate.js');
    expect(unknownNamedPromo('Kahit sa free balls niyo sa promotion sinasadya na tumama sa butata')).toBeNull();
    expect(unknownNamedPromo('how about the free spins promo')).toBeNull();
    expect(unknownNamedPromo('the Mega Jackpot Tuesday promo')).toBe('Mega Jackpot Tuesday');
  });
  test.each(['my free balls is always 0', 'Kahit sa free balls niyo sa promotion sinasadya na tumama sa butata', 'bakit wala akong napanalo sa free ball'])('result complaint: %s', async (msg) => {
    const { freeBallResultComplaint } = await import('../../src/pipeline/stages/conversation.js');
    expect(freeBallResultComplaint(msg)).toBe(true);
  });
  test.each(['how to claim free balls?', 'what is free ball', 'my deposit is always 0'])('not a result complaint: %s', async (msg) => {
    const { freeBallResultComplaint } = await import('../../src/pipeline/stages/conversation.js');
    expect(freeBallResultComplaint(msg)).toBe(false);
  });
});

// Owner 2026-10-28 (#85041): "can't play" → the game-issue screenshot, whatever the model says ("pwd" = pwede).
describe('reportsCantPlay', () => {
  test.each(['mam pwd po ba  Kasi  Hindi Ako maka pag laro', 'Di nmn Ako makalaro', 'hindi po ako makapaglaro', 'please fix it i cant play it because when i finally got the scatter its always loading', 'ayaw gumana ang laro'])(
    'can\'t play: %s', async (msg) => {
      const { reportsCantPlay } = await import('../../src/pipeline/stages/conversation.js');
      expect(reportsCantPlay(msg)).toBe(true);
    });
  test.each(['para makalaro na ako', 'Tanga wala yung deposit ko di ako makapaglaro', 'Nagdeposit ako 100 pero wala naman nakacredit sa account ko paano ako makalaro', "No need to deposit I can't play for free bonus", 'hindi ako maka login para makalaro'])(
    'not this flow: %s', async (msg) => {
      const { reportsCantPlay } = await import('../../src/pipeline/stages/conversation.js');
      expect(reportsCantPlay(msg)).toBe(false);
    });
});
