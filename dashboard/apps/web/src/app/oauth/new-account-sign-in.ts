"use client";

/**
 * Signing in an account the page has just created (first-run setup, an accepted
 * invite), and the move into the dashboard after it.
 *
 * Either step failing quietly lands the new account on the sign-in screen with
 * nothing said (BUG-0317), so every refusal comes back as the sentence to show,
 * and the session is read back before the page leaves.
 */

import { authClient, signIn } from "@/lib/auth-client";
import { refusalMessage, signInRefusal } from "./sign-in-refusal";

type AuthWords = Parameters<typeof refusalMessage>[1];

/** Null once the new account holds a session; otherwise why it does not. */
export async function signInNewAccount(email: string, password: string, t: AuthWords): Promise<string | null> {
    const { error } = await signIn.email({ email, password });
    const refusal = signInRefusal(error);
    if (refusal) {
        console.warn("polaris: signing the new account in was refused:", error);
        return refusalMessage(refusal, t);
    }
    const { data: session } = await authClient.getSession().catch(() => ({ data: null }));
    return session ? null : refusalMessage("failed", t);
}

/**
 * A whole page load into the dashboard. The router's move could reuse what it
 * had for `/` from before the session existed, and that is the sign-in screen;
 * a first entry has nothing worth keeping anyway.
 */
export function enterDashboard(): void {
    window.location.assign("/");
}
