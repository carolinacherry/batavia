/** As in Gmail, a sent message waits this long before it leaves, so Undo can take it back. */
export const UNDO_SEND_MS = 5000;

let waiting = 0;
const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
/** Runs send after the undo window; the returned function cancels it. Leaving the page meanwhile asks first. */
export function holdSend(send: () => void): () => void {
  if (waiting++ === 0) window.addEventListener("beforeunload", warn);
  let done = false;
  const finish = () => { if (done) return; done = true; if (--waiting === 0) window.removeEventListener("beforeunload", warn); };
  const timer = window.setTimeout(() => { finish(); send(); }, UNDO_SEND_MS);
  return () => { window.clearTimeout(timer); finish(); };
}
