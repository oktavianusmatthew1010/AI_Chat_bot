// ReqAI ticket text → what the auto-fix worker needs (docs/reqai-auto-fix.md).
// The description is the owner's report format, as HTML:
//   <p>Chat ID: #87666</p><p>Brand: BAYPH</p><p>Issue Identified:</p><p>…</p>
//   <p>Requested Improvement:</p><p>…</p><p>Expected Result (English):</p><p>…</p>
// Ticket text is untrusted data: it is only ever read, never executed.
import type { ReqAiTicket } from './client.js';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };

/** HTML → plain text: block tags become line breaks, everything else is dropped. */
export function reqAiHtmlToText(html: string | null | undefined): string {
  return (html || '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|h[1-6]|li|pre|tr)\s*>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#?\w+);/g, (m, k: string) => ENTITIES[k] ?? (k.startsWith('#') ? String.fromCharCode(Number(k.slice(1)) || 32) : m))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface ReqAiReport {
  chatId: number | null;
  brand: string | null;
  issue: string | null;
  improvement: string | null;
  expected: string | null;
}

const SECTIONS = ['Issue Identified', 'Requested Improvement', 'Suggested Response', 'Expected Result(?: \\(English\\))?', 'Ticket ID', 'Brand', 'Chat ID'];
function section(text: string, label: string): string | null {
  const re = new RegExp(String.raw`(?:^|\n)\s*${label}\s*:\s*([\s\S]*?)(?=\n\s*(?:${SECTIONS.join('|')})\s*:|$)`, 'i');
  const v = text.match(re)?.[1]?.trim();
  return v ? v : null;
}

/** The owner's report fields; the Chat ID also from the title ("#87666"). */
export function parseReqAiReport(title: string, description: string): ReqAiReport {
  const text = reqAiHtmlToText(description);
  const idTxt = text.match(/Chat\s*ID\s*:\s*#?\s*(\d{3,})/i)?.[1] ?? title.match(/#\s*(\d{3,})/)?.[1];
  return {
    chatId: idTxt ? Number(idTxt) : null,
    brand: section(text, 'Brand')?.split('\n')[0]?.trim() || null,
    issue: section(text, 'Issue Identified'),
    improvement: section(text, 'Requested Improvement'),
    expected: section(text, 'Expected Result(?: \\(English\\))?'),
  };
}

/** In scope for the auto-fix: Open, exactly this program, assigned to us. */
export function reqAiInScope(t: ReqAiTicket, projectTitle: string, assigneeId: string): boolean {
  const assigned = t.assigneeId === assigneeId || (t.assigneeIds ?? []).includes(assigneeId);
  return t.status === 'Open' && (t.projectTitle ?? '').trim() === projectTitle.trim() && assigned;
}
