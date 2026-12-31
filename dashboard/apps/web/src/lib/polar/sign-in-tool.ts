/**
 * Polar's `sign_in` tool: signing in to the page open in the person's browser
 * with a login from their vault. The vault is end-to-end encrypted, so the
 * extension does all of it; this side names who is asking, hands over the sites
 * the person blocked, and words how it ended.
 *
 * The input has no field for a user name, a password or an address, and the
 * answer is built field by field from a checked report, so nothing the
 * extension adds by mistake reaches the model.
 *
 * Server-only.
 */

import { z } from "zod";
import { tool, type FlexibleSchema, type ToolSet } from "ai";
import { refusalSentence, relaySentence } from "@/lib/polar/browser-tools";
import { browserPresent, browserSupports, runInBrowser } from "@/lib/polar/browser-relay";
import {
    browserTab,
    browserResult,
    signInLogin,
    signInAsker,
    SIGN_IN_FEATURE,
    type SignInAsker,
    type SignInReport
} from "@polaris/core/browser-agent";
import { SIGN_IN_TOOL } from "@/lib/polar/browser-steps";

export { SIGN_IN_TOOL };

/** Who a chat's sign-ins are filed under: one grant for Polar itself. */
export const CHAT_ASKER: SignInAsker = { kind: "chat", id: "polar", name: "Polar" };

const signInInput = z
    .object({
        tab: browserTab
            .optional()
            .describe(
                "The tab number a browser answer gave. Leave it out for the tab the person has in front."
            ),
        login: signInLogin
            .optional()
            .describe("Only after a choose answer: the id of the login to use.")
    })
    .strict();

function schema<T extends z.ZodType>(input: T): FlexibleSchema<z.infer<T>> {
    return input as unknown as FlexibleSchema<z.infer<T>>;
}

export type SignInToolResult =
    | {
          ok: boolean;
          state: SignInReport["state"];
          site?: string;
          tab: number;
          text: string;
          choices?: { login: string; name: string; user: string }[];
      }
    | { ok: false; text: string; noBrowser?: true };

export const UPDATE_EXTENSION_TEXT =
    "The person's Polaris browser extension is too old to sign in. Tell them to update it from Downloads (/account/downloads). Do not type the password yourself and do not ask for it.";

/** How a report reads to the model. Pure. */
export function signInSentence(report: SignInReport): string {
    const site = report.site ?? "that site";
    switch (report.state) {
        case "signed-in":
            return `Signed in to ${site}.`;
        case "filled-waiting":
            return `The saved login was filled in on ${site}, and the site has not moved on. Look at the page; do not sign in again unless it asks for the next step.`;
        case "needs-person":
            return {
                captcha: `${site} shows a captcha. Ask the person to solve it in their browser.`,
                passkey: `${site} asks for a passkey or security key. Ask the person to use it.`,
                code: `${site} asks for a code only the person has. Ask them to type it in the page.`,
                approval: "The person did not answer the extension's question, so nothing was filled. They can allow it and ask again.",
                "password-check": "That login asks for the master password every time, so only the person can fill it."
            }[report.need ?? "approval"];
        case "choose":
            return `There are several saved logins for ${site}. Call sign_in again with the login id of the right one; ask the person if it is not clear.`;
        case "no-login":
            return `There is no saved login for ${site} in the person's vault. Do not ask them for their password; they can sign in themselves.`;
        case "locked":
            return "The person's vault is locked in that browser, so nothing was filled. They can unlock it in the Polaris extension and ask again.";
        case "refused":
            return {
                denied: "The person said no, so nothing was filled. Do not try again unless they ask.",
                "insecure-page": "Nothing was filled: passwords are only typed into https pages.",
                "blocked-site": `The person blocked ${site}. Do not try it again.`,
                warning: `Nothing was filled: the Polaris extension is warning about ${site}.`,
                "no-form": "There is no sign-in form on the page. Open the site's sign-in page first.",
                "page-changed": "The page moved to another address, so nothing more was filled. Look at it before trying again."
            }[report.reason ?? "denied"];
    }
}

export interface SignInToolOptions {
    readonly asker: SignInAsker;
    /** Sites the person blocked in Polar's permissions. */
    readonly blocked: readonly string[];
    readonly run?: typeof runInBrowser;
}

/** Runs one sign-in and words how it ended. Exported for tests. */
export async function runSignIn(
    userId: string,
    input: z.infer<typeof signInInput>,
    options: SignInToolOptions
): Promise<SignInToolResult> {
    const asker = signInAsker.parse({
        ...options.asker,
        name: options.asker.name.slice(0, 80)
    });
    if (browserPresent(userId) && !browserSupports(userId, SIGN_IN_FEATURE))
        return { ok: false, text: UPDATE_EXTENSION_TEXT };
    const outcome = await (options.run ?? runInBrowser)(userId, {
        kind: "signin",
        ...input,
        asker,
        ...(options.blocked.length > 0 ? { blocked: options.blocked.slice(0, 500) } : {})
    });
    if (outcome.kind !== "answered") {
        return {
            ok: false,
            text: relaySentence(outcome),
            ...(outcome.kind === "absent" ? { noBrowser: true as const } : {})
        };
    }
    const parsed = browserResult.safeParse(outcome.result);
    if (!parsed.success) return { ok: false, text: refusalSentence("failed") };
    const result = parsed.data;
    if (!result.ok) return { ok: false, text: refusalSentence(result.refusal) };
    if (!("signIn" in result)) return { ok: false, text: refusalSentence("failed") };
    const report = result.signIn;
    if (report.used) {
        // Checked against what this account can open before anything is written.
        // Loaded on use: the log reaches sessions and settings no other part of
        // a chat turn needs.
        const { recordItemUse } = await import("@/lib/vault/access-log");
        await recordItemUse(userId, report.used, "polar", {
            by: asker.kind === "chat" ? "" : asker.name,
            asker: `${asker.kind}:${asker.id}`,
            site: report.site ?? ""
        }).catch((error: unknown) =>
            console.error("polar: could not record the use of a vault item:", error)
        );
    }
    return {
        ok: report.state === "signed-in" || report.state === "filled-waiting",
        state: report.state,
        ...(report.site ? { site: report.site } : {}),
        tab: result.tab,
        text: signInSentence(report),
        ...(report.choices
            ? {
                  choices: report.choices.map(({ login, name, user }) => ({ login, name, user }))
              }
            : {})
    };
}

/** The tool, as one person and one asker. */
export function polarSignInTools(userId: string, options: SignInToolOptions): ToolSet {
    return {
        [SIGN_IN_TOOL]: tool({
            description:
                "Sign in to the site open in the person's browser with the login saved in their vault. Open the sign-in page first. You never see or give a user name, password or code: the extension fills them, after asking the person. Use it whenever a page asks to sign in; never ask the person for a password.",
            inputSchema: schema(signInInput),
            execute: (input) => runSignIn(userId, input, options)
        })
    };
}
