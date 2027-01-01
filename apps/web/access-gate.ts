import type { IncomingMessage, ServerResponse } from "node:http";
import { accessTokenChecker, readAccessConfig, type AccessConfig } from "@batavia/core/access-token";

/**
 * Cloudflare Access in front of the app when it is opened from outside this Mac (app.<domain> through the Tunnel).
 * Access checks who you are; this is the app's own second lock, so a wrong setting in the dashboard can't open the app
 * to anyone: every request that didn't start on this Mac must carry a token Access signed for this application.
 * Config (not secret) lives in data/access.json: { "teamDomain": "https://<team>.cloudflareaccess.com", "aud": "<tag>", "hostname": "app.<domain>" }.
 */
export { readAccessConfig, type AccessConfig };

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A request came from outside this Mac if Cloudflare touched it or it asked for any host but this Mac's. */
export function fromOutside(req: IncomingMessage) {
  const host = (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
  return !LOCAL.has(host) || req.headers["cf-ray"] !== undefined || req.headers["cf-connecting-ip"] !== undefined;
}

/**
 * The icons and the web manifest hold nothing private, and a phone fetches them without the sign-in cookie when it adds the
 * app to the home screen. Exact paths, read-only methods: nothing else gets through without a token.
 */
const PUBLIC_FILES = new Set(["/favicon.svg", "/favicon-32.png", "/apple-touch-icon.png", "/icon-192.png", "/icon-512.png", "/manifest.webmanifest"]);
const isPublicFile = (req: IncomingMessage) => (req.method === "GET" || req.method === "HEAD") && PUBLIC_FILES.has((req.url ?? "").split("?")[0] ?? "");

/** Returns null when the request may go on, or why it may not: from outside this Mac it needs a token Access signed for this app. */
export function accessChecker(config: AccessConfig | null, fetchCerts?: Parameters<typeof accessTokenChecker>[1], now?: () => number) {
  const checkToken = config ? accessTokenChecker(config, fetchCerts, now) : null;
  return async (req: IncomingMessage): Promise<string | null> => {
    if (!fromOutside(req) || isPublicFile(req)) return null;
    if (!checkToken) return "This app isn't set up for access from outside this Mac.";
    return checkToken(req.headers["cf-access-jwt-assertion"]);
  };
}

/** Express-style middleware for the Vite servers: runs before the proxy, so the owner token is never added for a stranger. */
export function accessMiddleware(check: (req: IncomingMessage) => Promise<string | null>) {
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    // No other page may show the app inside a frame: a frame over hold-to-approve is how a click gets stolen. Set before
    // anything else answers, so the app, its files and a refusal all carry it.
    res.setHeader("content-security-policy", "frame-ancestors 'none'");
    res.setHeader("x-frame-options", "DENY");
    check(req).then(reason => {
      if (!reason) return next();
      res.statusCode = 403;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.setHeader("cache-control", "no-store");
      res.end("Forbidden. " + reason);
    }, () => { res.statusCode = 403; res.end("Forbidden."); });
  };
}
