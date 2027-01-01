// Checks how a tab on old code updates: pnpm --filter @batavia/web exec tsx src/lib/update.check.ts
import { entryOf, updateStep } from "./update";

let failed = 0;
const check = (name: string, ok: boolean) => { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) failed++; };

check("a current tab does nothing", updateStep({ outdated: false, hidden: true, busy: false }) === "wait");
check("an old tab in the background with nothing open reloads", updateStep({ outdated: true, hidden: true, busy: false }) === "reload");
check("an old tab in view offers a reload", updateStep({ outdated: true, hidden: false, busy: false }) === "note");
check("an old tab with a dialog, draft or typed text waits, in view or not", updateStep({ outdated: true, hidden: false, busy: true }) === "wait" && updateStep({ outdated: true, hidden: true, busy: true }) === "wait");

const page = '<head><script>/* theme */</script><script type="module" crossorigin src="/assets/index-1sB2Xtfz.js" blocking="render"></script></head>';
check("finds the entry file in the built page", entryOf(page) === "/assets/index-1sB2Xtfz.js");
check("skips an inline script before it", entryOf('<script type="module">x()</script>' + page) === "/assets/index-1sB2Xtfz.js");
check("a page without one gives nothing", entryOf("<html></html>") === null);

if (failed) throw new Error(failed + " failed");
console.log("all passed");
