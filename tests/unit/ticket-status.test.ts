import { describe, it, expect } from 'vitest';
import * as tk from '../../src/connectors/ticketing/client.js';

// #80874: the ticketing system requires Status since 2026-10-21 ("Status is
// required"); every ticket sends the old default, IN_PROGRESS.
describe('createTicket — Status', () => {
  it('adds Status IN_PROGRESS when none is given', async () => {
    await tk.createTicket({ Market: 'PHP', Remarks: 'x' });
    expect(tk._lastMockFields.Status).toBe('IN_PROGRESS');
  });
  it('keeps a Status the caller set', async () => {
    await tk.createTicket({ Market: 'PHP', Status: 'X. VOID TICKET' });
    expect(tk._lastMockFields.Status).toBe('X. VOID TICKET');
  });
});
