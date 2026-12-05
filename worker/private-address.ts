// Which addresses are private: the machine itself, a private network, a cloud's metadata service. The server's own
// browser (worker/render.ts: the Chrome on the AWS host, or local development's) refuses each request to one, so a
// page can't make it look at a service that the public can't reach. It reads only the address as written: a public
// name that the DNS sends to a private address passes.

/** Whether `a.b.c.d` is not a public address: this machine, a private or link-local network, or a reserved range. */
function privateV4(parts: number[]): boolean {
  const [a, b] = parts;
  return (
    a == 0 ||
    a == 10 ||
    a == 127 ||
    (a == 100 && b >= 64 && b <= 127) ||
    (a == 169 && b == 254) ||
    (a == 172 && b >= 16 && b <= 31) ||
    (a == 192 && b == 168) ||
    (a == 192 && b == 0 && parts[2] == 0) ||
    (a == 198 && (b == 18 || b == 19)) ||
    a >= 224
  );
}

/** Expands an IPv6 address (with optional `::` and dotted-quad IPv4 tail) into 8 16-bit groups; null if invalid. */
function parseV6(raw: string): number[] | null {
  let work = raw.toLowerCase();
  if (!work) return null;
  const lastColon = work.lastIndexOf(":");
  if (lastColon >= 0 && work.slice(lastColon + 1).includes(".")) {
    const parts = work.slice(lastColon + 1).split(".");
    if (parts.length != 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return null;
    const oct = parts.map(Number);
    if (oct.some((n) => n < 0 || n > 255)) return null;
    work = `${work.slice(0, lastColon + 1)}${((oct[0] << 8) | oct[1]).toString(16)}:${((oct[2] << 8) | oct[3]).toString(16)}`;
  }
  const halves = work.split("::");
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const out: number[] = [];
    for (const item of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(item)) return null;
      out.push(parseInt(item, 16));
    }
    return out;
  };
  const left = parsePart(halves[0]);
  if (!left) return null;
  if (halves.length == 1) return left.length == 8 ? left : null;
  const right = parsePart(halves[1]);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  return missing >= 1 ? [...left, ...Array<number>(missing).fill(0), ...right] : null;
}

/** Whether an IPv6 address (without brackets) is not a public one. Malformed addresses fail closed. */
function privateV6(host: string): boolean {
  const g = parseV6(host);
  if (!g) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g;
  const v4 = (hi: number, lo: number) => privateV4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  // ::/96 (unspecified, loopback, deprecated IPv4-compatible), ::ffff:0:0/96 (IPv4-mapped),
  // ::ffff:0:0:0/96 (RFC 2765 IPv4-translated), 64:ff9b::/96 (RFC 6052 NAT64): by their last 32 bits.
  if (
    (g0 == 0 && g1 == 0 && g2 == 0 && g3 == 0 && ((g4 == 0 && (g5 == 0 || g5 == 0xffff)) || (g4 == 0xffff && g5 == 0))) ||
    (g0 == 0x64 && g1 == 0xff9b && g2 == 0 && g3 == 0 && g4 == 0 && g5 == 0)
  ) {
    return v4(g6, g7);
  }
  // 64:ff9b:1::/48 (RFC 8215 local-use NAT64), 100::/64 (RFC 6666 discard-only).
  if ((g0 == 0x64 && g1 == 0xff9b && g2 == 1) || (g0 == 0x100 && g1 == 0 && g2 == 0 && g3 == 0)) return true;
  // 2002::/16 (RFC 3056 6to4): by its embedded IPv4 address.
  if (g0 == 0x2002) return v4(g1, g2);
  // fc00::/7 (private), fe80::/10 (link-local), fec0::/10 (deprecated site-local), ff00::/8 (multicast).
  return (g0 & 0xfe00) == 0xfc00 || (g0 & 0xffc0) == 0xfe80 || (g0 & 0xffc0) == 0xfec0 || (g0 & 0xff00) == 0xff00;
}

/** Whether a host is private: an address in a private range, or a name that only a private network knows. */
export function privateHost(hostname: string): boolean {
  let host = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!host) return true;
  if (host.startsWith("[") && host.endsWith("]")) return privateV6(host.slice(1, -1));
  if (host.includes(":")) return privateV6(host);
  // Normalize IPv4 shorthand, octal, hex or decimal forms (e.g. 127.1, 0177.0.0.1, 2130706433) via the URL host parser.
  try {
    host = new URL(`http://${host}/`).hostname.toLowerCase().replace(/\.+$/, "");
  } catch {
    return true;
  }
  if (host.startsWith("[") && host.endsWith("]")) return privateV6(host.slice(1, -1));
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return privateV4(host.split(".").map(Number));
  return !host.includes(".") || /(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/.test(host);
}

/**
 * Whether the server's own browser may ask the network for `url`: an http(s) or WebSocket address that isn't private,
 * or one of the origins in `allowed` (a test's own, on this machine). An address of no network (data:, blob:, about:)
 * always. (Erga's own addresses are not asked here: the render answers them itself.)
 */
export function reachable(url: string, allowed: readonly string[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (!/^(https?|wss?):$/.test(u.protocol)) return /^(data|blob|about):$/.test(u.protocol);
  const origin = `${u.protocol.replace("ws", "http")}//${u.host}`;
  return allowed.includes(origin) || !privateHost(u.hostname);
}
