import { expect, it } from 'vitest';
import { extractTicketRefs, ticketStatusReply } from '../../src/pipeline/stages/ticket-closure.js';

it('finds ticket numbers, any case, needs a digit', () => {
  expect(extractTicketRefs('status of my ticket TKMOCK101319080601 pls')).toEqual(['TKMOCK101319080601']);
  expect(extractTicketRefs('ticket tk0001234 and TK0001234')).toEqual(['TK0001234']);
  expect(extractTicketRefs('i use tkinter and thanks')).toEqual([]);
  expect(extractTicketRefs(null)).toEqual([]);
});

it('each answer names the ticket; only resolved says closed', () => {
  for (const a of ['resolved', 'open', 'unresolved', 'unknown', 'not_found'] as const) {
    for (const lang of ['en', 'tl']) expect(ticketStatusReply(lang, 'TK123456', 'dp_not_credited', a)).toContain('TK123456');
  }
  expect(ticketStatusReply('en', 'TK1234', 'wd_delay', 'resolved')).toMatch(/withdrawal ticket TK1234: our team has resolved it/);
  expect(ticketStatusReply('en', 'TK1234', null, 'open')).toMatch(/still working on it/);
  expect(ticketStatusReply('en', 'TK1234', null, 'unresolved')).not.toMatch(/resolved it|closed/);
});

it('spots a ticket follow-up without a number', async () => {
  const { asksTicketFollowUp } = await import('../../src/pipeline/stages/ticket-closure.js');
  for (const t of ['follow up ko lang po yung ticket ko', 'ano na po status ng ticket ko?', 'any update on my ticket?', 'kumusta na yung ticket', 'ang tagal ng ticket ko wala pa rin', 'Follow-up on my ticket please', 'my ticket'])
    expect(asksTicketFollowUp(t), t).toBe(true);
  for (const t of ['status of ticket TK0001234', 'can you create a ticket for me', 'pa-ticket po', 'hindi pa pumapasok deposit ko', 'what is a ticket?'])
    expect(asksTicketFollowUp(t), t).toBe(false);
});

it('ticket list: outcome per ticket, teammate only when needed', async () => {
  const { ticketListReply, ticketNoneForUserReply, TICKET_ASK_USERNAME } = await import('../../src/pipeline/stages/ticket-closure.js');
  const two = ticketListReply('en', [{ ref: 'TK1', queryType: 'wd_delay', answer: 'resolved' }, { ref: 'TK2', queryType: 'dp_not_credited', answer: 'open' }]);
  expect(two).toMatch(/TK1 \(withdrawal\): resolved and closed/);
  expect(two).toMatch(/TK2 \(deposit\): our team is still working on it/);
  expect(two).not.toMatch(/teammate/);
  expect(ticketListReply('tl', [{ ref: 'TK1', queryType: null, answer: 'unresolved' }, { ref: 'TK2', queryType: null, answer: 'open' }])).toMatch(/teammate/);
  expect(ticketNoneForUserReply('en', 'juan_23')).toContain('juan_23');
  expect(TICKET_ASK_USERNAME.tl).toMatch(/username/);
});

it('a bare reply to the username ask is the username', async () => {
  const { bareUsernameAnswer } = await import('../../src/pipeline/stages/ticket-closure.js');
  expect(bareUsernameAnswer('cairn')).toBe('cairn');
  expect(bareUsernameAnswer('cairn po')).toBe('cairn');
  expect(bareUsernameAnswer('username ko: juan_23')).toBe('juan_23');
  expect(bareUsernameAnswer("it's Bea.21")).toBe('Bea.21');
  for (const t of ['yes', 'ok po', 'hindi ko alam', 'wait lang', 'ano username ko?', 'the deposit is late']) expect(bareUsernameAnswer(t), t).toBeNull();
});

it('"any update?" style questions, short only', async () => {
  const { asksForUpdate } = await import('../../src/pipeline/stages/ticket-closure.js');
  for (const t of ['Okay, any update?', 'any update po?', 'update?', 'ano na po?', 'kamusta na po withdrawal ko', 'wala pa rin po', 'status?', 'still waiting']) expect(asksForUpdate(t), t).toBe(true);
  for (const t of ['hello', 'how do I deposit?', 'thank you', '', 'I want to know how to change my bank account and whether that would update the status of all my pending withdrawals today']) expect(asksForUpdate(t), t).toBe(false);
});

it('ticket outcome: own QR comments are dropped; staff names / internal chatter are rejected', async () => {
  const { outcomeInput, outcomeIsClean } = await import('../../src/pipeline/stages/ticket-outcome.js');
  const cs = [
    { author: 'AICS', body: 'QR code the member used to pay (sent in live chat #5).', at: '1' },
    { author: 'Benton', body: 'cancel due to member account invalid', at: '2' },
  ];
  expect(outcomeInput(cs)).toBe('[2] Benton: cancel due to member account invalid');
  expect(outcomeIsClean('Your withdrawal was cancelled because your account details could not be verified.', cs)).toBe(true);
  expect(outcomeIsClean('Benton cancelled your withdrawal.', cs)).toBe(false);
  expect(outcomeIsClean('Hi team, please disregard.', cs)).toBe(false);
});

it('"thanks, I\'ll wait" after a ticket number is an acknowledgement; a problem or question is not', async () => {
  const { isWaitAck, TICKET_WAIT_ACK_REPLY } = await import('../../src/pipeline/stages/ticket-closure.js');
  for (const t of ['Ok ill wait after 5-30minutes', 'thanks', 'thank you', 'Thank you, I\'ll wait', 'ok po salamat', 'sige po hintayin ko', 'noted, thanks!', 'okay', 'ty', 'ok will wait po', 'salamat po'])
    expect(isWaitAck(t), t).toBe(true);
  for (const t of ['I made a deposit but it has not been credited to my account', 'ok but when?', 'thanks, still not credited', 'any update?', 'still waiting', 'wala pa rin po', 'ok can I talk to an agent', 'hello', 'thanks, I also have a withdrawal issue', 'hindi pa po pumapasok', ''])
    expect(isWaitAck(t), t).toBe(false);
  expect(TICKET_WAIT_ACK_REPLY.en).toMatch(/Thank you for waiting.*anything else/);
  expect(TICKET_WAIT_ACK_REPLY.tl).toMatch(/paghihintay/);
});

it('Deposit Completed time: market time, every value shape the field may hold; junk → no time', async () => {
  const { completedAtLabel, ticketClosedReply, ticketStatusReply } = await import('../../src/pipeline/stages/ticket-closure.js');
  expect(completedAtLabel('2026-10-17T05:57:06.833Z', 'Asia/Manila')).toBe('October 17, 2026 at 1:57PM');
  expect(completedAtLabel('2026-10-16T16:05:00Z', 'Asia/Manila')).toBe('October 17, 2026 at 12:05AM');
  expect(completedAtLabel('2026-10-17T13:57:00+08:00', 'Asia/Manila')).toBe('October 17, 2026 at 1:57PM');
  expect(completedAtLabel('2026-10-17 13:57', 'Asia/Manila')).toBe('October 17, 2026 at 1:57PM');
  expect(completedAtLabel('2026-10-17T00:30:15', 'Asia/Manila')).toBe('October 17, 2026 at 12:30AM');
  expect(completedAtLabel('2026-10-17', 'Asia/Manila')).toBe('October 17, 2026');
  for (const v of [null, '', 'yes', 'true', 'done 1:57pm', '2026-13-01', '2026-10-17T25:00']) expect(completedAtLabel(v, 'Asia/Manila'), String(v)).toBeNull();

  const at = 'October 17, 2026 at 1:57PM';
  expect(ticketClosedReply('en', 'TK1', 'dp_not_credited', null, at)).toBe("Update on your deposit ticket TK1: our team has resolved it and the ticket is now closed. ✅ Your deposit was completed on October 17, 2026 at 1:57PM. If anything still isn't right, just reply here and we'll help you right away. 🙏");
  expect(ticketClosedReply('tl', 'TK1', 'dp_not_credited', null, at)).toContain('closed na ang ticket. ✅ Na-complete po ang inyong deposit noong October 17, 2026, 1:57PM. Kung');
  expect(ticketClosedReply('tl', 'TK1', 'dp_not_credited', 'Your deposit was credited.', at)).toContain('The ticket is now closed. Your deposit was completed on October 17, 2026 at 1:57PM. If');
  expect(ticketStatusReply('en', 'TK1', 'dp_not_credited', 'resolved', null, at)).toContain('now closed. ✅ Your deposit was completed on October 17, 2026 at 1:57PM. If');
  expect(ticketStatusReply('en', 'TK1', 'dp_not_credited', 'open', null, at)).not.toMatch(/completed on/);
  expect(ticketClosedReply('en', 'TK1', 'dp_not_credited')).not.toMatch(/completed on/);
});
