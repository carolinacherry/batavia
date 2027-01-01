/**
 * The developer docs, in reading order. Used by the server plugin in vite.config.ts that serves
 * the raw files (/docs/*.md, /llms.txt, /llms-full.txt).
 */
export interface DocPage { slug: string; path: string; title: string; blurb: string }

export const DOC_PAGES: DocPage[] = [
  { slug: "overview", path: "docs/README.md", title: "Overview", blurb: "Message flow, ports, secrets, agent access, checks." },
  { slug: "architecture", path: "docs/architecture.md", title: "Architecture", blurb: "What Batavia does, how the parts fit, what isn't built." },
  { slug: "running", path: "docs/running.md", title: "Running", blurb: "Setup, deploys, backups, connecting agents, checks." },
  { slug: "privacy", path: "docs/where-mail-goes.md", title: "Privacy", blurb: "What Cloudflare, Resend and agents can read." },
  { slug: "cloudflare", path: "docs/cloudflare.md", title: "Cloudflare", blurb: "Email Routing, Worker, Tunnel, backups." },
  { slug: "stalwart", path: "docs/stalwart.md", title: "Stalwart", blurb: "Accounts, listeners, filters, limits." },
  { slug: "resend", path: "docs/resend.md", title: "Resend", blurb: "Domain, sending key, bounces, tracking." },
  { slug: "agents", path: "AGENTS.md", title: "Coding agents", blurb: "Where to start and what never to touch." },
  { slug: "security", path: "SECURITY.md", title: "Security", blurb: "Threat model and the rules the code enforces." },
];

/** /llms.txt: what each page covers and where its raw Markdown is. */
export function llmsIndex(): string {
  return [
    "# Batavia",
    "",
    "> Self-hosted mail and calendar with agent approvals. These docs cover setup and checks for each service Batavia runs on.",
    "",
    "Start with /AGENTS.md. Every page in one file: /llms-full.txt",
    "",
    "## Docs",
    "",
    ...DOC_PAGES.map(p => "- [" + p.title + "](/" + p.path + "): " + p.blurb),
    "",
  ].join("\n");
}

/** /llms-full.txt: every page in order, each headed by its path in the repo. */
export function llmsFull(read: (path: string) => string): string {
  return DOC_PAGES.map(p => "<!-- " + p.path + " -->\n\n" + read(p.path).trim() + "\n").join("\n\n");
}
