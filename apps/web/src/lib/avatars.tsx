import type { AgentAvatar, AgentRecord } from "./api";

/**
 * Agent avatars: official marks, original shapes, or an uploaded photo, all chosen by the owner.
 * No shape is ever assigned by default; a Claude Code agent shows the Claude mark until the owner picks something else.
 */

const N = 120;
const outline = (r: (t: number) => number) => {
  const pts: string[] = [];
  for (let i = 0; i < N; i++) { const t = (i / N) * Math.PI * 2; const k = r(t); pts.push((50 + k * Math.cos(t)).toFixed(2) + " " + (50 + k * Math.sin(t)).toFixed(2)); }
  return "M" + pts.join("L") + "Z";
};
const superellipse = (n: number, a = 38) => (t: number) => a / Math.pow(Math.pow(Math.abs(Math.cos(t)), n) + Math.pow(Math.abs(Math.sin(t)), n), 1 / n);

/** Twelve smooth shapes, each a closed curve from a polar function. Original drawings, not another product's set. */
export const SHAPES: Record<string, string> = {
  pebble: outline(t => 37 + 2.5 * Math.cos(2 * t + 0.6)),
  squircle: outline(superellipse(4.2)),
  tile: outline(t => superellipse(4.2, 36)(t - Math.PI / 4) * 0.98),
  clover: outline(t => 30 + 8 * Math.cos(4 * t)),
  flower: outline(t => 31 + 6 * Math.cos(6 * t)),
  daisy: outline(t => 32 + 4.5 * Math.cos(8 * t)),
  capsule: outline(superellipse(2.2, 37)),
  hex: outline(t => 35 + 2.5 * Math.cos(6 * t)),
  blob: outline(t => superellipse(2.6, 37)(t) * (1 + 0.08 * Math.cos(3 * t))),
  tri: outline(t => 34 + 6 * Math.cos(3 * (t + Math.PI / 2))),
  drop: outline(t => 34 + 6 * Math.sin(t + Math.PI / 2)),
  star: outline(t => 30 + 7 * Math.cos(5 * (t + Math.PI / 2))),
};
/** Neutrals and clear hues. No violet, indigo or pink. */
export const COLORS = ["#ece9e3", "#2b2b2b", "#8c6a4f", "#d9573b", "#e9a23b", "#e8cf55", "#5fa86f", "#3f8f8a", "#4a7fd0", "#8a94a3"];
const DARK = new Set(["#2b2b2b", "#4a7fd0", "#3f8f8a", "#8c6a4f", "#d9573b"]);

/** Official marks with a verified source. Claude: Simple Icons (CC0 artwork, the mark is Anthropic's), taken from claude.ai. */
export const LOGOS = { claude: { label: "Claude", background: "#d97757", path: "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" } } as const;

/** What an agent shows: its own choice, else the official mark for its type, else nothing. */
export function avatarOf(agent: AgentRecord): AgentAvatar | null {
  if (agent.avatar) return agent.avatar.kind === "none" ? null : agent.avatar;
  return agent.runtime === "claude-code" ? { kind: "logo", id: "claude" } : null;
}

export function ShapeMark({ shape, color, size }: { shape: string; color: string; size: number }) {
  const eye = DARK.has(color) ? "rgba(255,255,255,.92)" : "rgba(20,20,20,.82)";
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <path d={SHAPES[shape] ?? SHAPES.pebble} fill={color} />
      <ellipse cx="45" cy="46" rx="4.4" ry="5.6" fill={eye} />
      <ellipse cx="60" cy="46" rx="4.4" ry="5.6" fill={eye} />
    </svg>
  );
}

export function LogoMark({ id, size }: { id: keyof typeof LOGOS; size: number }) {
  const logo = LOGOS[id];
  return (
    <span aria-hidden="true" style={{ display: "grid", placeItems: "center", width: size, height: size, borderRadius: size * 0.28, background: logo.background, flex: "none" }}>
      <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24"><path d={logo.path} fill="#fff" /></svg>
    </span>
  );
}

/** The agent's avatar as an image URL, for components that take one (the room's member stack). Null when it has none. */
export function avatarSrc(agent: AgentRecord): string | null {
  const a = avatarOf(agent);
  if (!a) return null;
  if (a.kind === "photo") return "/api/ui/photos/" + agent.id + "?v=" + a.v;
  const svg = a.kind === "logo"
    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="${LOGOS[a.id].background}"/><g transform="translate(5 5) scale(.583)"><path d="${LOGOS[a.id].path}" fill="#fff"/></g></svg>`
    : a.kind === "shape"
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="${SHAPES[a.shape] ?? SHAPES.pebble}" fill="${a.color}"/><ellipse cx="45" cy="46" rx="4.4" ry="5.6" fill="${DARK.has(a.color) ? "#fff" : "#141414"}"/><ellipse cx="60" cy="46" rx="4.4" ry="5.6" fill="${DARK.has(a.color) ? "#fff" : "#141414"}"/></svg>`
      : null;
  return svg ? "data:image/svg+xml;utf8," + encodeURIComponent(svg) : null;
}

/** The agent's avatar at a size, or an empty slot of that size so names in a list still line up. */
export function AgentMark({ agent, size }: { agent: AgentRecord; size: number }) {
  const a = avatarOf(agent);
  const box = { width: size, height: size, flex: "none" } as const;
  if (!a) return <span aria-hidden="true" style={box} />;
  if (a.kind === "logo") return <LogoMark id={a.id} size={size} />;
  if (a.kind === "shape") return <ShapeMark shape={a.shape} color={a.color} size={size} />;
  if (a.kind === "photo") return <img src={"/api/ui/photos/" + agent.id + "?v=" + a.v} alt="" width={size} height={size} style={{ ...box, borderRadius: "50%", objectFit: "cover" }} />;
  return <span aria-hidden="true" style={box} />;
}

/** Square-crops an image file to 256px and re-encodes it, which also drops location data and anything else in the file. */
export async function prepareImage(file: File): Promise<{ type: "image/webp" | "image/png"; data: string }> {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error("Pick a PNG, JPEG or WebP image.");
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  canvas.getContext("2d")!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256);
  const blob = await new Promise<Blob>((ok, fail) => canvas.toBlob(b => b ? ok(b) : fail(new Error("Could not read that image.")), "image/webp", 0.9));
  // A browser without WebP encoding hands back PNG instead.
  const type = blob.type === "image/webp" ? "image/webp" : "image/png";
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { type, data: btoa(bin) };
}
