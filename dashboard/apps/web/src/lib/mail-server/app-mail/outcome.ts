/**
 * What became of a message: read from the engine's notices and from the mail that
 * comes back about one. No database here.
 */

import { longId } from "./keys";
import * as core from "@polaris/core";

export type Outcome = "delivered" | "delayed" | "bounced" | "complained";

export interface MessageOutcome {
    readonly messageId: string;
    readonly address: string | null;
    readonly outcome: Outcome;
    readonly detail: string;
}

const RETURNS = new RegExp(`${core.MAIL_APPS_NAME}\\+([0-9a-f]{32})@`, "i");

/** Where whatever comes back about a message goes, which says which one it was. */
export function returnAddress(shortId: string, domain: string): string {
    return `${core.MAIL_APPS_NAME}+${shortId}@${domain}`;
}

const OUTCOMES: Readonly<Record<string, Outcome>> = {
    "delivery.dsn-success": "delivered",
    "delivery.dsn-temp-fail": "delayed",
    "delivery.dsn-perm-fail": "bounced"
};

/** One notice from the engine, when it is about a message an application sent. */
export function outcomeOf(event: { type: string; data?: Record<string, unknown> }): MessageOutcome | null {
    const outcome = OUTCOMES[event.type];
    const from = event.data?.from;
    const to = event.data?.to;
    if (!outcome || typeof from !== "string" || typeof to !== "string") return null;
    const id = RETURNS.exec(from)?.[1];
    if (!id) return null;
    const code = typeof event.data?.code === "number" ? String(event.data.code) : "";
    const details = typeof event.data?.details === "string" ? event.data.details : "";
    return {
        messageId: longId(id.toLowerCase()),
        address: to.trim().toLowerCase(),
        outcome,
        detail: `${code} ${details}`.trim().slice(0, 500)
    };
}

const field = (raw: string, name: string) =>
    new RegExp(`^${name}:[ \\t]*(.+(?:\\r?\\n[ \\t].+)*)`, "im")
        .exec(raw)?.[1]
        ?.replace(/\s+/g, " ")
        .trim() ?? "";

const addressIn = (value: string) =>
    /([^\s<>;,]+@[^\s<>;,]+)/.exec(value)?.[1]?.toLowerCase() ?? null;

/** A message that came back: another server's bounce (RFC 3464) or a report of spam
 *  (RFC 5965). An out-of-office reply says nothing about delivery and is null. */
export function outcomeOfReturn(raw: string): MessageOutcome | null {
    const id = RETURNS.exec(raw)?.[1] ?? /^Message-ID:\s*<([0-9a-f]{32})@/im.exec(raw)?.[1];
    if (!id) return null;
    const messageId = longId(id.toLowerCase());
    if (/^Feedback-Type:\s*abuse/im.test(raw))
        return {
            messageId,
            address: addressIn(field(raw, "Original-Rcpt-To")),
            outcome: "complained",
            detail: field(raw, "User-Agent").slice(0, 500)
        };
    const action = field(raw, "Action").toLowerCase();
    if (action !== "failed" && action !== "delayed") return null;
    const said = field(raw, "Diagnostic-Code").replace(/^smtp;\s*/i, "") || field(raw, "Status");
    return {
        messageId,
        address: addressIn(field(raw, "Original-Recipient")) ?? addressIn(field(raw, "Final-Recipient")),
        outcome: action === "failed" ? "bounced" : "delayed",
        detail: said.slice(0, 500)
    };
}

/** Whether a refusal says the address itself is no good, rather than this message, this
 *  sender or a full mailbox: writing to it again would only be refused again. */
export function addressIsBad(detail: string): boolean {
    return (
        /\b5\.1\.(?:1|2|3|6|10)\b/.test(detail) ||
        /no MX record found|null MX|user unknown|no such user|mailbox does not exist|unknown recipient/i.test(detail)
    );
}
