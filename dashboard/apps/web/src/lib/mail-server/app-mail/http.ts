/**
 * What every `/api/v1/email` route shares: who is calling, how often, and how a
 * refusal is said. A project's own key (`pme_`) sends for that project; an account's
 * API key sends through the mail servers that account manages.
 */

import { workingApiUrl } from "@/lib/api-host-status";
import { publicApiUrl } from "@/lib/api-addresses";
import { ZodError } from "zod";
import { callerWithKey } from "./senders";
import { appBaseUrl } from "@/lib/domain-service";
import { actingUser } from "@/lib/mcp/acting-user";
import { MailServerAccessError } from "../access";
import { mailServerAppInstalled } from "../app-install";
import { readCappedBody } from "@/lib/request-body";
import { rateLimit } from "@/lib/rate-limit-service";
import { authenticateApiKey } from "@/lib/api-key-auth";
import { withKeyUsage } from "@/lib/api-usage/recorder";
import { callerId, MailAppRefusal, type Caller } from "./send";

const NO_STORE = { "cache-control": "no-store" };
/** Reads and address checks one caller may ask for in a minute. */
const READS_PER_MINUTE = 600;

export interface EmailRouteContext {
    readonly caller: Caller;
    readonly request: Request;
    readonly params: Readonly<Record<string, string>>;
}

const refusal = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });

async function callerOf(request: Request): Promise<Caller> {
    const token = /^bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    if (token?.startsWith("pme_")) {
        const caller = await callerWithKey(token);
        if (!caller) throw new MailAppRefusal(401, "This project may no longer send email. Deploy it again if it was allowed since.");
        return caller;
    }
    const principal = await authenticateApiKey(request);
    if (!principal) throw new MailAppRefusal(401, "Unauthorized");
    if (!principal.scopes.includes("mailserver.send"))
        throw new MailAppRefusal(403, "This API key does not have the mailserver.send permission.");
    // Made for one Deploy project, which sends with the key it is handed.
    if (principal.projectId) throw new MailAppRefusal(403, "This API key is for one project's deploys only.");
    const user = await actingUser(principal.userId);
    if (!user) throw new MailAppRefusal(401, "Unauthorized");
    return { kind: "account", userId: user.id, isAdmin: user.isAdmin };
}

/** `sends`: counted by the sending itself, which has its own larger allowance. */
export function emailRoute(sends: boolean, handler: (context: EmailRouteContext) => Promise<Response>) {
    return withKeyUsage(
        async (request: Request, segment: { params: Promise<Record<string, string>> }): Promise<Response> => {
            try {
                const caller = await callerOf(request);
                if (!(await mailServerAppInstalled())) throw new MailAppRefusal(404, "Mail server is not installed.");
                if (!sends) {
                    const allowed = await rateLimit(`mail-app-read:${callerId(caller)}`, READS_PER_MINUTE, 60_000);
                    if (!allowed.ok) throw new MailAppRefusal(429, "Too many calls with this key. Try again in a minute.");
                }
                return await handler({ caller, request, params: (await segment.params) ?? {} });
            } catch (caught) {
                if (caught instanceof ZodError) {
                    const first = caught.issues[0];
                    const where = first?.path.join(".");
                    return refusal(400, where ? `${where}: ${first?.message}` : (first?.message ?? "Bad request"));
                }
                if (caught instanceof MailAppRefusal) return refusal(caught.status, caught.message);
                if (caught instanceof MailServerAccessError) return refusal(409, caught.message);
                console.error(`polaris: ${request.method} ${new URL(request.url).pathname} failed:`, caught);
                return refusal(500, "Polaris could not do that. Try again with the same Idempotency-Key.");
            }
        }
    );
}

/** The body as JSON, read no further than `most` bytes. */
export async function jsonBody(request: Request, most: number): Promise<unknown> {
    const bytes = await readCappedBody(request, most);
    if (!bytes) throw new MailAppRefusal(413, `The request is larger than ${Math.floor(most / 1024 ** 2)} MB.`);
    try {
        return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
        throw new MailAppRefusal(400, "The request body is not JSON.");
    }
}

export const answer = (data: unknown, status = 200) => Response.json(data, { status, headers: NO_STORE });

/** Where an application outside Polaris sends to. */
export async function emailApiUrl(): Promise<string> {
    return publicApiUrl("/api/v1/email", await workingApiUrl(), await appBaseUrl());
}
