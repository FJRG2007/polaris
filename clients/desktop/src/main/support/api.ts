/**
 * The server's side of Get help, asked with the window's own sign-in
 * (`/api/apps/remote-desktops/support`). Free of Electron: the fetch is handed in.
 */

import { z } from "zod";
import type { SupportApi } from "./session";

export type SupportFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** A sentence that may be shown as it is. */
export class SupportRefusal extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SupportRefusal";
    }
}

/** This app's account cannot do it, or there is none: a helper's code can still be taken as a guest. */
export class AccountRefusal extends SupportRefusal {
    readonly guestMay = true;
}

const SIGNED_OUT = "Sign in to Polaris in this app to show a code of your own.";
const OUTDATED =
    "This Polaris cannot give remote support yet. An administrator can add the Remote desktops app, or update Polaris from Settings, and then try again.";

const PATH = "/api/apps/remote-desktops/support";
const TIMEOUT_MS = 15_000;
/** A profile photo above this is not worth putting in a prompt. */
const PICTURE_BYTES = 512 * 1024;

const ticketSchema = z.object({ token: z.string().min(1).max(1024), path: z.string().startsWith("/").max(200) });
const bindingSchema = z.string().regex(/^https:\/\/[^\s/]{1,200}$/).optional();
const codeSchema = z.object({
    code: z.object({
        sessionId: z.string().uuid(),
        rendezvous: z.string().regex(/^\d{4}$/),
        ticket: ticketSchema,
        binding: bindingSchema
    })
});
const redeemSchema = z.object({
    session: z.object({ sessionId: z.string().uuid(), issuerName: z.string().max(200), ticket: ticketSchema, binding: bindingSchema })
});
const guestSchema = z.object({
    session: redeemSchema.shape.session.extend({ guestKey: z.string().min(1).max(128) })
});
const helperSchema = z.object({ helper: z.object({ id: z.string().uuid(), name: z.string().max(200) }).nullable() });
const refusalSchema = z.object({ error: z.string().min(1).max(400) });

/** One POST to a support route, with what went wrong as a sentence. */
function asker(url: string, fetch: SupportFetch, credentials: "include" | "omit") {
    return async function ask<T>(body: object, schema: z.ZodType<T>): Promise<T> {
        const response = await fetch(url, {
            method: "POST",
            credentials,
            cache: "no-store",
            headers: { "content-type": "application/json", "x-polaris-support": "2" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
        const json: unknown = await response.json().catch(() => null);
        if (response.status === 401) throw new AccountRefusal(SIGNED_OUT);
        if (response.status === 404 || response.status === 503) throw new SupportRefusal(OUTDATED);
        if (!response.ok) {
            const refusal = refusalSchema.safeParse(json);
            const words = refusal.success ? refusal.data.error : "Polaris could not do that. Try again.";
            // What a Polaris from before this version of the header answers.
            if (response.status === 403 && words === "forbidden") throw new SupportRefusal(OUTDATED);
            throw response.status === 403 ? new AccountRefusal(words) : new SupportRefusal(words);
        }
        const parsed = schema.safeParse(json);
        if (!parsed.success) throw new SupportRefusal("Polaris answered something this app does not understand. Update Polaris and this app.");
        return parsed.data;
    };
}

/**
 * The same questions with no account, for a Polaris nobody here is signed in to.
 * A guest can only take a helper's code, and keeps the key of that one session.
 */
export function createGuestSupportApi(origin: string, fetch: SupportFetch): SupportApi {
    const ask = asker(`${origin}${PATH}/guest`, fetch, "omit");
    let key = "";
    return {
        code: () => Promise.reject(new AccountRefusal(SIGNED_OUT)),
        redeem: async (rendezvous, invite) => {
            const { session } = await ask({ op: "redeem", rendezvous, ...(invite ? { invite } : {}) }, guestSchema);
            key = session.guestKey;
            return session;
        },
        helper: async (id) => {
            const { helper } = await ask({ op: "helper", id, key }, helperSchema);
            return helper ? { name: helper.name, picture: null } : null;
        },
        end: async (id) => {
            await ask({ op: "end", id, key }, z.object({ ended: z.literal(true) }));
        }
    };
}

export function createSupportApi(origin: string, fetch: SupportFetch): SupportApi {
    const ask = asker(`${origin}${PATH}`, fetch, "include");

    /** The helper's photo as a data URL, since the prompt's page loads nothing from the network. */
    async function picture(userId: string): Promise<string | null> {
        try {
            const response = await fetch(`${origin}/api/avatar/${userId}`, { credentials: "include", signal: AbortSignal.timeout(5000) });
            const type = response.headers.get("content-type")?.split(";")[0] ?? "";
            if (!response.ok || !/^image\/(png|jpeg|webp|gif|avif)$/.test(type)) return null;
            const bytes = new Uint8Array(await response.arrayBuffer());
            if (bytes.length > PICTURE_BYTES) return null;
            return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
        } catch {
            return null;
        }
    }

    return {
        code: async () => (await ask({ op: "code" }, codeSchema)).code,
        redeem: async (rendezvous) => (await ask({ op: "redeem", rendezvous }, redeemSchema)).session,
        helper: async (id) => {
            const { helper } = await ask({ op: "helper", id }, helperSchema);
            return helper ? { name: helper.name, picture: await picture(helper.id) } : null;
        },
        end: async (id) => {
            await ask({ op: "end", id }, z.object({ ended: z.literal(true) }));
        }
    };
}
