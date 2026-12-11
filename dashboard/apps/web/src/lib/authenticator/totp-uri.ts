/** The `secret` query parameter of an otpauth:// URI, for manual entry. */
export function secretFromUri(uri: string): string {
    try {
        return new URL(uri).searchParams.get("secret") ?? "";
    } catch {
        return "";
    }
}

/** Format a base32 secret in groups of four so it can be typed without losing place. */
export function groupSecret(secret: string): string {
    return secret.replace(/(.{4})/g, "$1 ").trim();
}
