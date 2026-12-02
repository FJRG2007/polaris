/**
 * A random version 4 UUID, on any page.
 *
 * `crypto.randomUUID` exists only in a secure context, and Polaris is routinely
 * reached over plain http on a LAN address (`http://192.168.1.10`), where calling
 * it throws `crypto.randomUUID is not a function` and takes the page down with
 * it. `crypto.getRandomValues` is there on every page and in Node, so the same
 * 122 random bits come from it when `randomUUID` is missing (RFC 9562, section
 * 5.4). Client code calls this instead of `crypto.randomUUID`; a guard test in
 * apps/web enforces it.
 */
export function randomUuid(): `${string}-${string}-${string}-${string}-${string}` {
    const source = globalThis.crypto;
    if (typeof source.randomUUID === "function") return source.randomUUID();
    const bytes = source.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
