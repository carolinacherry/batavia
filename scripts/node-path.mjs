import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The Node a background service should run. Homebrew's Node reports a path inside one version's folder
 * (Cellar/node/25.1.0/bin/node), which `brew upgrade` deletes, and the service would then never start again. Its opt
 * link stays across upgrades.
 */
export function nodePath(execPath = process.execPath, exists = existsSync) {
  const cellar = /^(.*)\/Cellar\/(node(?:@\d+)?)\/[^/]+\/bin\/node$/.exec(execPath);
  const stable = cellar && resolve(cellar[1], "opt", cellar[2], "bin/node");
  return stable && exists(stable) ? stable : execPath;
}

/** The installed services (launchd files in `dir`) whose program is gone, such as a Node version that was removed. */
export function missingPrograms(dir, exists = existsSync) {
  const gone = [];
  for (const file of exists(dir) ? readdirSync(dir).filter(f => /^dev\.batavia\..*\.plist$/.test(f)).sort() : []) {
    const program = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(readFileSync(resolve(dir, file), "utf8"))?.[1];
    if (program && !exists(program)) gone.push({ service: file.replace(/\.plist$/, ""), program });
  }
  return gone;
}
