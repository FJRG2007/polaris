/**
 * Sealing a secret an app keeps in its own tables (host API 1.12): a client
 * key, an API token, a licence key. Sealed under the instance's master key,
 * like every credential Polaris stores, and handed back as one opaque string
 * so an app's own SQL can keep it in a text column. The app never sees the key.
 *
 * Server-only.
 */

import { loadEnv } from "@polaris/config";
import { decryptSecret, encryptSecret } from "@polaris/storage";

const VERSION = "v1";

/** The secret, sealed: `v1.<key id>.<nonce>.<ciphertext>`, base64url parts. */
export async function sealAppSecret(secret: string): Promise<string> {
    const blob = encryptSecret(secret, loadEnv().POLARIS_MASTER_KEY);
    return [VERSION, Buffer.from(blob.keyId, "utf8").toString("base64url"), blob.nonce.toString("base64url"), blob.ciphertext.toString("base64url")].join(".");
}

/** The secret, or null when the text is not one this sealed or its master key is gone. */
export async function openAppSecret(sealed: string): Promise<string | null> {
    const parts = typeof sealed === "string" ? sealed.split(".") : [];
    if (parts.length !== 4 || parts[0] !== VERSION) return null;
    try {
        return decryptSecret(
            {
                keyId: Buffer.from(parts[1]!, "base64url").toString("utf8"),
                nonce: Buffer.from(parts[2]!, "base64url"),
                ciphertext: Buffer.from(parts[3]!, "base64url")
            },
            loadEnv().POLARIS_MASTER_KEY
        );
    } catch {
        return null;
    }
}
