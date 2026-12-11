// ReqAI auto-fix (docs/reqai-auto-fix.md, owner 2026-10-30): ticket parsing and scope.
import { expect, test } from 'vitest';
import { parseReqAiReport, reqAiHtmlToText, reqAiInScope } from '../../src/connectors/reqai/parse.js';

// The detail response from docs/req-ai-integration.md (TKT-0427).
const DESC = '<p>Chat ID: #87666</p><p>Brand: BAYPH</p><p>Issue Identified:</p><p>The AI CS provide inaccurate guidelines since member is using Gcash to deposit AI CS provide a guideline on how to get receipt in Paymaya.</p><p>Requested Improvement:</p><p>AI CS should request for appropriate receipt, and guide member using their correct e-wallet on how to get the receipt.</p><p>Expected Result (English):</p><p>"AI CS expecting to know when to send the guidelines on how to get receipt using Gcash or Paymaya based on members Ewallet used."</p>';

test('the owner report fields come out of the ticket HTML', () => {
  const r = parseReqAiReport('#87666', DESC);
  expect(r.chatId).toBe(87666);
  expect(r.brand).toBe('BAYPH');
  expect(r.issue).toMatch(/^The AI CS provide inaccurate guidelines/);
  expect(r.improvement).toMatch(/^AI CS should request for appropriate receipt/);
  expect(r.expected).toMatch(/based on members Ewallet used/);
  expect(reqAiHtmlToText('<p>a &amp; b</p><ul><li>one</li></ul>')).toBe('a & b\n- one');
});

test('the Chat ID falls back to the title; no Chat ID → null', () => {
  expect(parseReqAiReport('#88716 duplicate ticket', '<p>Brand: ROLLPH</p>').chatId).toBe(88716);
  expect(parseReqAiReport('Duplicate ticket', '<p>no id here</p>').chatId).toBeNull();
});

test('only Open tickets on exactly "Chat Bot AI CS Platform" assigned to us are in scope', () => {
  const base = { id: 'tk_1', title: '#1', description: '', status: 'Open', projectTitle: 'Chat Bot AI CS Platform', assigneeId: 'u_1785741820779' };
  const me = 'u_1785741820779', prog = 'Chat Bot AI CS Platform';
  expect(reqAiInScope(base, prog, me)).toBe(true);
  expect(reqAiInScope({ ...base, assigneeId: null, assigneeIds: [me] }, prog, me)).toBe(true);
  expect(reqAiInScope({ ...base, status: 'In progress' }, prog, me)).toBe(false);
  expect(reqAiInScope({ ...base, status: 'Closed' }, prog, me)).toBe(false);
  expect(reqAiInScope({ ...base, projectTitle: 'Another Program' }, prog, me)).toBe(false);
  expect(reqAiInScope({ ...base, assigneeId: 'u_someone_else' }, prog, me)).toBe(false);
});
