/**
 * The app's credentials as one string per column, sealed by the host
 * (`host.appSecrets`), so the app never sees the key they are sealed under.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";

export async function sealSecret(secret: string): Promise<string> {
    const sealed = await host.appSecrets.seal(secret);
    return [sealed.secretKeyId, sealed.secretNonce, sealed.encryptedSecret]
        .map((part) => Buffer.from(part).toString("base64url"))
        .join(".");
}

/** The secret, or null when the text is not one `sealSecret` made or its key is gone. */
export async function openSecret(text: string): Promise<string | null> {
    const [keyId, nonce, ciphertext, ...rest] = text.split(".").map((part) => Buffer.from(part, "base64url"));
    if (!keyId || !nonce || !ciphertext || rest.length) return null;
    return host.appSecrets.open({
        secretKeyId: keyId.toString("utf8"),
        secretNonce: nonce,
        encryptedSecret: ciphertext
    });
}
