import { connect } from "node:net";

/**
 * Hands one raw message to the local Stalwart over SMTP. Minimal on purpose: loopback only, no TLS or auth, one
 * message per connection. Lines starting with a dot are escaped, as SMTP requires.
 */
export function deliverLocal(opts: { host: string; port: number; from: string; to: string[]; raw: Uint8Array }): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = connect(opts.port, opts.host);
    sock.setTimeout(20_000, () => { sock.destroy(); reject(new Error("SMTP timed out")); });
    let buffer = "";
    const steps: { send: () => string | Buffer; expect: number }[] = [
      { send: () => "", expect: 220 },
      { send: () => "EHLO batavia.local\r\n", expect: 250 },
      { send: () => "MAIL FROM:<" + opts.from + ">\r\n", expect: 250 },
      ...opts.to.map(t => ({ send: () => "RCPT TO:<" + t + ">\r\n", expect: 250 })),
      { send: () => "DATA\r\n", expect: 354 },
      { send: () => Buffer.concat([Buffer.from(Buffer.from(opts.raw).toString("binary").replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..").replace(/(\r\n)?$/, "\r\n"), "binary"), Buffer.from(".\r\n")]), expect: 250 },
      { send: () => "QUIT\r\n", expect: 221 },
    ];
    let i = 0;
    sock.on("data", chunk => {
      buffer += chunk.toString("utf8");
      // A reply is complete when its last line has a space after the code (multi-line replies use a dash).
      const lines = buffer.split("\r\n").filter(Boolean);
      const last = lines.at(-1);
      if (!last || !/^\d{3} /.test(last) || !buffer.endsWith("\r\n")) return;
      buffer = "";
      const code = Number(last.slice(0, 3));
      if (code !== steps[i]!.expect) { sock.destroy(); reject(new Error("SMTP " + code + ": " + last.slice(4))); return; }
      i++;
      if (i >= steps.length) { sock.end(); resolve(); return; }
      sock.write(steps[i]!.send());
    });
    sock.on("error", reject);
  });
}
