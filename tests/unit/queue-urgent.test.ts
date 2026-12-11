// Owner 2026-10-19: a "Yes, Live Agent" click / "live agent" message must not
// wait behind other chats' AI turns when every queue slot is busy.
import { afterEach, expect, it } from 'vitest';

process.env.NODE_ENV = 'test';
const q = await import('../../src/queue/index.js');

afterEach(() => q.setLiveConcurrency(null));

it('at the cap a normal job waits, an urgent one starts — but never ahead of its own chat', async () => {
  q.setLiveConcurrency(1);
  const started: string[] = [];
  const gates = new Map<string, () => void>();
  q.registerHandler('t.block', (p: { id: string }) => new Promise<void>((res) => { started.push(p.id); gates.set(p.id, res); }));
  q.enqueue('t.block', { id: 'A' }, 'chat-a');                    // takes the only slot
  q.enqueue('t.block', { id: 'B' }, 'chat-b');                    // normal: waits for a slot
  q.enqueue('t.block', { id: 'C' }, 'chat-c', { urgent: true });  // urgent: starts now
  q.enqueue('t.block', { id: 'A2' }, 'chat-a', { urgent: true }); // urgent, but chat-a is busy: waits for A
  await new Promise((r) => setTimeout(r, 10));
  expect(started).toEqual(['A', 'C']);
  gates.get('A')!();
  await new Promise((r) => setTimeout(r, 10));
  expect(started).toContain('A2');
  for (const id of ['B', 'C', 'A2']) gates.get(id)?.();
  await new Promise((r) => setTimeout(r, 10));
  gates.get('B')?.();
  await q.flushQueue();
  expect(started.sort()).toEqual(['A', 'A2', 'B', 'C']);
});
