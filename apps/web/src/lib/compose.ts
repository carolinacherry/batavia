/** Opens the compose window from anywhere (sidebar, c, palette, Forward). The dock opens a new window for each, or brings forward the one already holding that draft. */
export interface ComposeDraft {
  to?: string; subject?: string; body?: string;
  /** Reopening a saved draft: its id, and what it held. */
  draftId?: string; cc?: string; bcc?: string; html?: string; attachments?: { blobId: string; name: string; type: string; size: number }[];
}

const EVENT = "batavia:compose";
export const openCompose = (draft: ComposeDraft = {}) => window.dispatchEvent(new CustomEvent<ComposeDraft>(EVENT, { detail: draft }));
export function onCompose(handler: (draft: ComposeDraft) => void) {
  const listener = (e: Event) => handler((e as CustomEvent<ComposeDraft>).detail);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
