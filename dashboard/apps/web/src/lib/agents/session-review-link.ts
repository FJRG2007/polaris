/**
 * The key a review pass on the native engine calls its model with.
 *
 * The review's id signed with the app secret (`scoped-model-token.ts`). Nothing
 * stores it: the container's environment holds it and the compatible API derives
 * it again, accepting it only while that pass is running (`reviewForToken`). It
 * opens model calls on the account that owns the review and nothing else.
 *
 * Server-only.
 */

import { mintScopedToken, readScopedToken, type TokenKind } from "@/lib/agents/scoped-model-token";

const KIND: TokenKind = { prefix: "rv.", label: "review-model" };

export function reviewModelToken(reviewId: string): string {
    return mintScopedToken(KIND, reviewId);
}

/** The review id a token names, or null when it is not one of ours or was altered. */
export function reviewIdOfToken(token: string): string | null {
    return readScopedToken(KIND, token, false);
}
