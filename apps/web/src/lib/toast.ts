import type { ReactNode } from "react";

/** Raises the app's toast from any screen, optionally with one action such as Undo. The app shell renders it. */
export interface ToastMessage { title: string; description?: string; action?: { label: string; onClick: () => void }; duration?: number; icon?: ReactNode }

const EVENT = "batavia:toast";
export const showToast = (message: ToastMessage) => window.dispatchEvent(new CustomEvent<ToastMessage>(EVENT, { detail: message }));
export function onToast(handler: (message: ToastMessage) => void) {
  const listener = (e: Event) => handler((e as CustomEvent<ToastMessage>).detail);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
