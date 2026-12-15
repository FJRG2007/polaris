/**
 * What an approval card shows about a call, worked out from the parts the
 * chat already holds: the site a page read or a browser call reaches, why an
 * approved call failed, and which waiting page reads one card answers
 * together. Pure and client-safe.
 */

import { READ_TOOL } from "@/lib/polar/web-sources";
import { hostOfUrl } from "@/lib/polar/permission-mode";
import { browserStepOf } from "@/lib/polar/browser-steps";

/** The site a call's card asks about, or "" for a call that reaches none. */
export function approvalSiteOf(name: string, input: unknown): string {
    if (name === READ_TOOL) {
        const url = (input as { url?: unknown } | null)?.url;
        return typeof url === "string" ? (hostOfUrl(url) ?? "") : "";
    }
    return browserStepOf(name, input)?.site ?? "";
}

interface FailedPart {
    state?: string;
    output?: unknown;
    errorText?: string;
}

/** Why a call that ran did not work, or undefined when it worked or has not run. */
export function failureOf(part: FailedPart): string | undefined {
    if (part.state === "output-error") return part.errorText?.trim() || undefined;
    if (part.state !== "output-available") return undefined;
    const output = part.output as { ok?: unknown; text?: unknown } | null;
    if (output?.ok !== false) return undefined;
    return typeof output.text === "string" && output.text.trim() ? output.text.trim() : undefined;
}

interface WaitingPart {
    type: string;
    state?: string;
    toolName?: string;
    input?: unknown;
    approval?: { id: string };
}

/** A tool part's name: `tool-<name>`, or the dynamic part's own. */
function nameOf(part: WaitingPart): string {
    return part.type === "dynamic-tool" ? (part.toolName ?? "") : part.type.replace(/^tool-/, "");
}

export interface SiteBatch {
    /** The part the one card is drawn at. */
    first: number;
    /** Every part it answers, in order. */
    indexes: number[];
    approvals: string[];
    sites: string[];
}

/**
 * The page reads waiting on the person in one message, when there are two or
 * more: one card answers them all ("Allow reading these 5 sites") instead of
 * a card each. Null otherwise.
 */
export function siteBatchOf(parts: readonly WaitingPart[]): SiteBatch | null {
    const indexes: number[] = [];
    const approvals: string[] = [];
    const sites: string[] = [];
    parts.forEach((part, index) => {
        if (part.state !== "approval-requested" || !part.approval) return;
        if (nameOf(part) !== READ_TOOL) return;
        const site = approvalSiteOf(READ_TOOL, part.input);
        if (!site) return;
        indexes.push(index);
        approvals.push(part.approval.id);
        if (!sites.includes(site)) sites.push(site);
    });
    if (indexes.length < 2) return null;
    return { first: indexes[0]!, indexes, approvals, sites };
}
