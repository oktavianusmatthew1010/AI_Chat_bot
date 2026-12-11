// In-app confirm / prompt dialogs (owner request 2026-10-05) — replace the
// browser's window.confirm / window.prompt, whose popup says
// "dash-chat.96ghq.com says". <DialogHost/> (page.tsx) renders them.
// highlight: a value shown large in a box under the message (e.g. the new
// number for a bulk edit); detail: a line under it (e.g. what gets overwritten).
export interface ConfirmOpts { title: string; message?: string; highlight?: string; detail?: string; okLabel?: string; cancelLabel?: string; tone?: 'danger' | 'primary' }
export interface PromptOpts extends ConfirmOpts { placeholder?: string; inputType?: 'text' | 'password'; minLength?: number }
export type DialogRequest =
  | { kind: 'confirm'; opts: ConfirmOpts; resolve: (v: boolean) => void }
  | { kind: 'prompt'; opts: PromptOpts; resolve: (v: string | null) => void };

function open(req: DialogRequest): void {
  window.dispatchEvent(new CustomEvent('aics-dialog', { detail: req }));
}
export function confirmDialog(opts: ConfirmOpts): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  return new Promise((resolve) => open({ kind: 'confirm', opts, resolve }));
}
export function promptDialog(opts: PromptOpts): Promise<string | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => open({ kind: 'prompt', opts, resolve }));
}
