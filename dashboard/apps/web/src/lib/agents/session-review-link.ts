/**
 * The key a review pass on the native engine calls its model with.
 *
 * The review's id signed with the app secret every install already has, under
 * its own label so no other signed value can stand in for it. Nothing stores
 * it: the container's environment holds it and the compatible API derives it
 * again, accepting it only while that pass is running (`reviewForToken`). It
 * opens model calls on the account that owns the review and nothing else.
 *
 * Server-only.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { loadEnv } from "@polaris/config";

const PREFIX = "rv.";

function sign(reviewId: string): string {
    return createHmac("sha256", loadEnv().POLARIS_AUTH_SECRET).update(`review-model:${reviewId}`).digest("base64url");
}

export function reviewModelToken(reviewId: string): string {
    return `${PREFIX}${reviewId}.${sign(reviewId)}`;
}

/** The review id a token names, or null when it is not one of ours or was altered. */
export function reviewIdOfToken(token: string): string | null {
    if (!token.startsWith(PREFIX)) return null;
    const rest = token.slice(PREFIX.length);
    const dot = rest.lastIndexOf(".");
    if (dot < 1) return null;
    const id = rest.slice(0, dot);
    const given = Buffer.from(rest.slice(dot + 1));
    const wanted = Buffer.from(sign(id));
    return given.length === wanted.length && timingSafeEqual(given, wanted) ? id : null;
}
