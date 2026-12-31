/**
 * Whether a delivery really came from the forge the pipeline's hook was made on,
 * and what the forge calls the event.
 */

import type { ForgeKind } from "@polaris/core";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Compared as digests, so neither the length nor the content leaks by timing. */
function same(a: string, b: string): boolean {
    const digest = (value: string): Buffer => createHash("sha256").update(value).digest();
    return timingSafeEqual(digest(a), digest(b));
}

export function verifyDelivery(
    kind: ForgeKind,
    headers: Headers,
    body: Buffer,
    secret: string
): boolean {
    // GitLab does not sign: it sends the secret back.
    if (kind === "gitlab") {
        const token = headers.get("x-gitlab-token");
        return token !== null && same(token, secret);
    }
    const hex = createHmac("sha256", secret).update(body).digest("hex");
    const prefixed = headers.get("x-hub-signature-256") ?? headers.get("x-hub-signature");
    if (kind === "github" || kind === "bitbucket")
        return prefixed !== null && same(prefixed, `sha256=${hex}`);
    const bare = headers.get("x-forgejo-signature") ?? headers.get("x-gitea-signature");
    return bare !== null && same(bare, hex);
}

export function deliveryEvent(kind: ForgeKind, headers: Headers): string {
    const name = {
        github: "x-github-event",
        gitlab: "x-gitlab-event",
        gitea: "x-gitea-event",
        forgejo: "x-gitea-event",
        bitbucket: "x-event-key"
    }[kind];
    return headers.get(name) ?? headers.get("x-forgejo-event") ?? "";
}
