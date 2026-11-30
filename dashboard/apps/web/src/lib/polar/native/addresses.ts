/**
 * The addresses the native engine refuses before any request leaves the
 * session: a first line in front of Polaris's own guarded fetch, which checks
 * the resolved address of every hop on the server (`lib/polar/web.ts`).
 *
 * WebFetch reads only public pages, so it refuses credentials in the address,
 * names that only mean something on a private network (`localhost`,
 * `*.local`, `*.internal`, a name with no dot) and every literal address that
 * is not public. A Monitor WebSocket runs on the session's own machine and
 * may watch a server the session started on loopback, but never a cloud
 * metadata endpoint or a link-local address. Pure.
 */

/** Why the address is refused, or null when it may be asked for. */
export function refusedAddress(raw: string, options: { readonly allowLoopback?: boolean; readonly schemes: readonly string[] }): string | null {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return "That is not a valid address.";
    }
    if (!options.schemes.includes(url.protocol.replace(/:$/, ""))) {
        return `Only ${options.schemes.map((scheme) => `${scheme}://`).join(" and ")} addresses are allowed.`;
    }
    if (url.username || url.password) return "Remove the credentials from the address.";
    if (/[\s\u0000-\u001f]/.test(raw)) return "Remove the whitespace from the address.";
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    const literal = ipv4Of(host) ?? (host.includes(":") ? host : null);
    if (literal) {
        const kind = literalKind(literal);
        if (kind === "public") return null;
        if (kind === "loopback" && options.allowLoopback) return null;
        return `${host} is a ${kind === "loopback" ? "loopback" : kind === "metadata" ? "cloud metadata" : "private"} address, which cannot be reached from here.`;
    }
    const local = host === "localhost" || host.endsWith(".localhost");
    if (local) return options.allowLoopback ? null : `${host} is a local name, which cannot be reached from here.`;
    if (!host.includes(".") || /\.(local|internal|intranet|lan|home|corp|localdomain)$/.test(host) || host === "metadata.google.internal") {
        return `${host} is not a public name, which cannot be reached from here.`;
    }
    return null;
}

/** A dotted IPv4 address as four numbers, or null for a name. An integer,
 *  hex or shortened form ("2130706433", "0x7f.1", "127.1") and an octet over
 *  255 come back as 0.0.0.0, which is refused: browsers and resolvers read
 *  those as addresses, often loopback ones. */
function ipv4Of(host: string): number[] | null {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
        // A bare integer or hex host ("2130706433", "0x7f.1") is an address too.
        if (/^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){0,3}$/i.test(host)) return [0, 0, 0, 0];
        return null;
    }
    const parts = host.split(".").map(Number);
    return parts.every((part) => part <= 255) ? parts : [0, 0, 0, 0];
}

type LiteralKind = "public" | "loopback" | "metadata" | "private";

function literalKind(literal: number[] | string): LiteralKind {
    if (Array.isArray(literal)) {
        const [a, b] = literal as [number, number, number, number];
        if (a === 127) return "loopback";
        if (a === 169 && b === 254) return "metadata";
        if (a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "private";
        if ((a === 100 && b >= 64 && b <= 127) || a >= 224 || (a === 198 && (b === 18 || b === 19))) return "private";
        if (a === 192 && b === 0 && literal[2] === 0) return "private";
        return "public";
    }
    const v6 = literal.toLowerCase();
    if (v6 === "::1") return "loopback";
    if (v6 === "::" ) return "private";
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(v6);
    if (mapped) return literalKind(ipv4Of(mapped[1]!) ?? [0, 0, 0, 0]);
    if (v6.startsWith("::ffff:")) return "private";
    if (v6.startsWith("fd00:ec2:")) return "metadata";
    if (/^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith("ff")) return "private";
    return "public";
}
