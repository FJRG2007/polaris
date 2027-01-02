/**
 * The Polaris address a person types or pastes, reduced to one stored form (its
 * origin). A key travels with every request, so plain HTTP is taken only where
 * the traffic cannot leave the person's own network.
 */

export type AddressProblem = "empty" | "invalid" | "credentials" | "insecure";
export type Address = { ok: true; origin: string } | { ok: false; problem: AddressProblem };

/** Names that only resolve on a local network. */
const LOCAL_SUFFIXES = [".localhost", ".local", ".lan", ".internal", ".home.arpa"];

export function isPrivateHost(host: string): boolean {
    const name = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (name.includes(":")) return name === "::1" || /^f[cd][0-9a-f]{2}:/.test(name) || /^fe[89ab][0-9a-f]:/.test(name);
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name);
    if (v4) {
        const [a, b] = [Number(v4[1]), Number(v4[2])];
        return (
            a === 127 ||
            a === 10 ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) ||
            (a === 169 && b === 254) ||
            // Carrier-grade range, where private mesh networks put their machines.
            (a === 100 && b >= 64 && b <= 127)
        );
    }
    // A single label is a machine name on the local network.
    return !name.includes(".") || LOCAL_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

export function parseAddress(input: string): Address {
    const typed = input.trim();
    if (!typed) return { ok: false, problem: "empty" };
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`;
    let url: URL;
    try {
        url = new URL(withScheme);
    } catch {
        return { ok: false, problem: "invalid" };
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, problem: "invalid" };
    if (url.username || url.password) return { ok: false, problem: "credentials" };
    if (url.protocol === "http:" && !isPrivateHost(url.hostname)) return { ok: false, problem: "insecure" };
    return { ok: true, origin: url.origin };
}
