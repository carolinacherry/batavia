// The backup file format: "AMBK1", a 12-byte nonce, the AES-256-GCM ciphertext of a gzipped tar, a 16-byte tag.
// Everything is streamed, so a mail store of any size fits in memory, and the unencrypted archive never exists
// outside a folder only the owner can open.
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { closeSync, createReadStream, createWriteStream, openSync, readSync, rmSync, statSync } from "node:fs";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";

const MAGIC = Buffer.from("AMBK1");
const NONCE = 12, TAG = 16;

export async function sha256(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/** Packs a folder straight into an encrypted file: tar's output goes through the cipher, never to disk. */
export async function seal(folder, key, out) {
  const iv = randomBytes(NONCE);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const tar = spawn("/usr/bin/tar", ["-czf", "-", "-C", folder, "."], { stdio: ["ignore", "pipe", "inherit"] });
  const closed = once(tar, "close");
  try {
    await pipeline(tar.stdout, cipher, async function* (sealed) {
      yield MAGIC; yield iv;
      yield* sealed;
      yield cipher.getAuthTag();
    }, createWriteStream(out, { mode: 0o600 }));
    const [code] = await closed;
    if (code !== 0) throw new Error("tar stopped with code " + code + ".");
  } catch (e) { tar.kill(); rmSync(out, { force: true }); throw e; }
}

/** Decrypts a backup file into a tar archive. The archive is removed again unless the whole file passes its tag. */
export async function open(sealed, key, out) {
  const size = statSync(sealed).size;
  const head = Buffer.alloc(MAGIC.length + NONCE), tag = Buffer.alloc(TAG);
  const fd = openSync(sealed, "r");
  try {
    if (size < head.length + TAG || readSync(fd, head, 0, head.length, 0) !== head.length || !head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("This is not a Batavia backup.");
    readSync(fd, tag, 0, TAG, size - TAG);
  } finally { closeSync(fd); }
  const decipher = createDecipheriv("aes-256-gcm", key, head.subarray(MAGIC.length));
  decipher.setAuthTag(tag);
  try {
    await pipeline(createReadStream(sealed, { start: head.length, end: size - TAG - 1 }), decipher, createWriteStream(out, { mode: 0o600 }));
  } catch {
    rmSync(out, { force: true });
    throw new Error("Could not decrypt the backup: wrong key, or the file was changed.");
  }
}
