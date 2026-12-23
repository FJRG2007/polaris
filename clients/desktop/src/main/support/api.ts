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

const PATH = "/api/apps/remote-desktops/support";
const TIMEOUT_MS = 15_000;
/** A profile photo above this is not worth putting in a prompt. */
const PICTURE_BYTES = 512 * 1024;

const ticketSchema = z.object({ token: z.string().min(1).max(1024), path: z.string().startsWith("/").max(200) });
const codeSchema = z.object({
    code: z.object({
        sessionId: z.string().uuid(),
        rendezvous: z.string().regex(/^\d{4}$/),
        expiresAt: z.number(),
        ticket: ticketSchema
    })
});
const redeemSchema = z.object({ session: z.object({ sessionId: z.string().uuid(), issuerName: z.string().max(200), ticket: ticketSchema }) });
const helperSchema = z.object({ helper: z.object({ id: z.string().uuid(), name: z.string().max(200) }).nullable() });
const refusalSchema = z.object({ error: z.string().min(1).max(400) });

export function createSupportApi(origin: string, fetch: SupportFetch): SupportApi {
    async function ask<T>(body: object, schema: z.ZodType<T>): Promise<T> {
        const response = await fetch(`${origin}${PATH}`, {
            method: "POST",
            credentials: "include",
            cache: "no-store",
            headers: { "content-type": "application/json", "x-polaris-support": "1" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
        const json: unknown = await response.json().catch(() => null);
        if (response.status === 401) throw new SupportRefusal("Sign in to Polaris in this app first, then ask for help.");
        if (response.status === 404 || response.status === 503) {
            throw new SupportRefusal(
                "This Polaris cannot give remote support yet. An administrator can add the Remote desktops app, or update Polaris from Settings, and then try again."
            );
        }
        if (!response.ok) {
            const refusal = refusalSchema.safeParse(json);
            throw new SupportRefusal(refusal.success ? refusal.data.error : "Polaris could not do that. Try again.");
        }
        const parsed = schema.safeParse(json);
        if (!parsed.success) throw new SupportRefusal("Polaris answered something this app does not understand. Update Polaris and this app.");
        return parsed.data;
    }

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
