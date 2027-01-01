import { StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/geist";
import "@fontsource-variable/inter";
import "@/components/arc/foundation.css";
import "./app.css";
import { App } from "./App";
import { loadFonts, revealIfComplete, startBoot } from "./lib/boot";
import { readStored } from "./lib/persist";
import { firstRun } from "./lib/route";

// The first launch opens on the intro, which starts with Welcome, decided before the first paint so the inbox never flashes behind it.
// The installer opens the setup page, so a new install sees the intro before it and the intro leads there.
// This browser's record is only a fast first answer: the account's own record follows with bootstrap (App.tsx) and wins.
if ((!window.location.hash || window.location.hash.startsWith("#/setup")) && !readStored("local", "onboarding.seen", false)) {
  firstRun.from = window.location.hash;
  window.location.replace("#/intro");
}
startBoot();
// Rendered synchronously, then revealed in the same task when the screen is complete from cache: index.html holds the
// first paint until this module has run, so a reload paints the finished screen first (lib/boot.ts).
void loadFonts();
const root = createRoot(document.getElementById("root")!);
flushSync(() => root.render(<StrictMode><App /></StrictMode>));
revealIfComplete();
