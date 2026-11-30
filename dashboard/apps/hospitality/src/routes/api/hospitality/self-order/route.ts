/**
 * `/api/hospitality/self-order`: a table's ordering page (`/hospitality-link/t/<token>`)
 * on the guest's phone. GET `?t=<token>&menu=1` is the menu as that table
 * orders from it now; GET `?t=<token>&p=<phone>` is what this phone sent and
 * where each round is. POST sends a round, or a call for the waiter or the
 * bill. No sign-in: the table's token is the only key, it reaches that table
 * only while its venue takes orders from the table, and a phone reads only
 * its own rounds. Limited per address and per table, since anybody can ask;
 * every body is checked before anything is read.
 */

import { host } from "@polaris/app-host";
import { callFromTable, readTableMenu, readTableStatus, submitTableRound } from "../../../../lib/self-order";
import { guestPostInput, PHONE_ID, TABLE_TOKEN } from "../../../../model/self-order";

/** A table's phones ask every few seconds while the page is open; a busy room shares one address. */
const READS_PER_MINUTE = 240;
const WRITES_PER_MINUTE = 30;
/** One table's rounds and calls per minute, from every phone at it. */
const TABLE_WRITES_PER_MINUTE = 12;
/** A round of the largest size is a few kilobytes. */
const MAX_BODY = 32 * 1024;

const NO_STORE = { "cache-control": "no-store" };
const slow = () => Response.json({ error: "slow" }, { status: 429, headers: { "retry-after": "60" } });
const gone = () => Response.json({ error: "gone" }, { status: 404, headers: NO_STORE });

async function allowed(key: string, per: number): Promise<boolean> {
    return (await host.rateLimitService.rateLimit(key, per, 60_000)).ok;
}

async function ip(): Promise<string> {
    return (await host.requestContext.clientIp()) ?? "unknown";
}

export async function GET(request: Request): Promise<Response> {
    if (!(await allowed(`hospitality.selforder.read:${await ip()}`, READS_PER_MINUTE))) return slow();
    const params = new URL(request.url).searchParams;
    const token = params.get("t") ?? "";
    if (!TABLE_TOKEN.test(token)) return gone();
    if (params.get("menu") !== null) {
        const menu = await readTableMenu(token);
        return menu ? Response.json(menu, { headers: NO_STORE }) : gone();
    }
    const phone = params.get("p") ?? "";
    if (!PHONE_ID.test(phone)) return gone();
    const status = await readTableStatus(token, phone);
    return status ? Response.json(status, { headers: NO_STORE }) : gone();
}

async function body(request: Request): Promise<unknown> {
    try {
        const text = await request.text();
        return text.length > MAX_BODY ? null : (JSON.parse(text) as unknown);
    } catch {
        return null;
    }
}

export async function POST(request: Request): Promise<Response> {
    if (!(await allowed(`hospitality.selforder.write:${await ip()}`, WRITES_PER_MINUTE))) return slow();
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > MAX_BODY) return Response.json({ error: "invalid" }, { status: 413 });
    const input = guestPostInput.safeParse(await body(request));
    if (!input.success) return Response.json({ error: "invalid" }, { status: 400, headers: NO_STORE });
    if (!(await allowed(`hospitality.selforder.table:${input.data.token}`, TABLE_WRITES_PER_MINUTE))) return slow();
    if (input.data.action === "call") {
        return (await callFromTable(input.data.token, input.data.phoneId, input.data.kind)) ? Response.json({ ok: true }, { headers: NO_STORE }) : gone();
    }
    const answer = await submitTableRound(input.data.token, input.data.phoneId, input.data.round);
    if (answer.ok) return Response.json(answer, { headers: NO_STORE });
    if (answer.error === "gone") return gone();
    return Response.json(answer, { status: 409, headers: NO_STORE });
}
