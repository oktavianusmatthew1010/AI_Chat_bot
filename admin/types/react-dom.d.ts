// Minimal typing for react-dom's createPortal (no @types/react-dom installed).
// Used to render floating panels on document.body so a transformed ancestor
// (the cards' entrance animation) can't offset a position:fixed popup.
declare module 'react-dom' {
  import type { ReactNode, ReactPortal } from 'react';
  export function createPortal(children: ReactNode, container: Element | DocumentFragment, key?: string | null): ReactPortal;
}
