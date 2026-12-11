// On-screen confirmation popup (owner request 2026-10-05: "Successful status
// popup after pressing Save"). Any component calls showToast(); the single
// <ToastHost/> in page.tsx shows it fixed at the top of the screen, so it is
// seen wherever the page is scrolled (the old messages sat at the page bottom).
export type ToastKind = 'success' | 'error';
export function showToast(text: string, kind: ToastKind = 'success'): void {
  if (typeof window === 'undefined' || !text) return;
  window.dispatchEvent(new CustomEvent('aics-toast', { detail: { text, kind } }));
}
