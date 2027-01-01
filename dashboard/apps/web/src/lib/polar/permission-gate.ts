/**
 * The person's permission mode, applied to one chat turn (`permission-mode.ts`
 * for the rules, `permission-store.ts` for where they live).
 *
 * Every tool the turn offers gets an approval that asks the gate first:
 * a site the person blocked is refused where the call runs, the mode and the
 * auto-approved kinds let a call through without a card, and otherwise the
 * tool's own rule decides, as it did before modes existed.
 *
 * Two causes of being asked the same thing again are closed here:
 * - A site approved earlier in the conversation is not asked about again in
 *   it (`hostsApprovedIn`): a page-read card for page reads, a browser card
 *   for the browser. Reading a page never approves acting as the person.
 *   "Always for this site" is stored on the server (`domainGrantsIn`), so it
 *   outlives the conversation, the browser and a restart; from a page-read
 *   card it trusts the site for reading only.
 * - A change the person already approved that ran and answered is not run,
 *   nor asked about, a second time in the same turn: the model gets the
 *   earlier answer back (`repeatedAnswer`). An approved call that failed used
 *   to come back as a fresh card, again and again.
 *
 * Server-only, pure but for the tools it wraps.
 */

import { COMPUTER_TOOLS, isComputerTool } from "@/lib/polar/computer-steps";
import type { ToolSet } from "ai";
import * as perm from "@/lib/polar/permission-mode";
import { browserHighRisk } from "@polaris/core/browser-agent";
import { SERVER_COMMAND_TOOL } from "@/lib/polar/server-command";
import { readPageApproval } from "@/lib/polar/web";
import { READ_TOOL, SEARCH_TOOLS } from "@/lib/polar/web-sources";
import {
    ALWAYS_SITE_REASON,
    ALWAYS_SUBDOMAINS_REASON,
    isBrowserTool
} from "@/lib/polar/browser-steps";
import { approvedKeysIn, commandOf, siteOfTab, type BrowserInput } from "@/lib/polar/browser-tools";

type Verdict = "approved" | "user-approval";
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each approval takes its own options
type ApprovalFn = (input: unknown, options: any) => Verdict | Promise<Verdict>;
/** A tool's approval as streamText takes it: a fixed answer or a function. */
type Approval = Verdict | ApprovalFn;

interface ModelMessageLike {
    role: string;
    content: unknown;
}

interface ContentPart {
    type?: string;
    toolCallId?: string;
    toolName?: string;
    input?: unknown;
    output?: unknown;
    approvalId?: string;
    approved?: boolean;
    reason?: string;
}

/** What the gate knows about a tool besides its name. */
export interface GateTool {
    category?: string;
    writes?: boolean;
    destructive?: boolean;
}

const MEMORY_TOOLS: ReadonlySet<string> = new Set(["polar_remember", "polar_update_memory"]);

function record(input: unknown): Record<string, unknown> {
    return input && typeof input === "object" ? (input as Record<string, unknown>) : {};
}

function partsOf(messages: readonly ModelMessageLike[]): ContentPart[] {
    return messages.flatMap((message) =>
        Array.isArray(message.content) ? (message.content as ContentPart[]) : []
    );
}

/** The messages of the turn in progress: everything after the last one the person sent. */
function currentTurn(messages: readonly ModelMessageLike[]): ModelMessageLike[] {
    let at = messages.length;
    while (at > 0 && messages[at - 1]!.role !== "user") at -= 1;
    return messages.slice(at);
}

/** The host a call reaches, as the server reads it from the call itself. Pure. */
export function callHost(
    name: string,
    input: unknown,
    messages: readonly ModelMessageLike[] = []
): string | null {
    const fields = record(input);
    if (name === READ_TOOL)
        return typeof fields.url === "string" ? perm.hostOfUrl(fields.url) : null;
    if (!isBrowserTool(name)) return null;
    const opening = fields.action === "open" || name === "browser_open";
    if (opening) return typeof fields.url === "string" ? perm.hostOfUrl(fields.url) : null;
    if (typeof fields.site === "string" && fields.site.trim()) return perm.bareHost(fields.site);
    if (typeof fields.tab === "number") {
        const site = siteOfTab(fields.tab, messages);
        return site ? perm.bareHost(site) : null;
    }
    return null;
}

/** What one call is, for the gate. Pure. */
export function callKind(
    name: string,
    input: unknown,
    described: GateTool | undefined,
    messages: readonly ModelMessageLike[] = []
): perm.CallKind {
    const host = callHost(name, input, messages);
    if (name === READ_TOOL) {
        const composed = readPageApproval(input, messages) === "user-approval";
        return { category: "read_web", risky: composed, highRisk: false, host };
    }
    if (SEARCH_TOOLS.includes(name))
        return { category: "read_web", risky: false, highRisk: false, host: null };
    if (isBrowserTool(name)) {
        const fields = record(input);
        const command = commandOf(fields as BrowserInput);
        if (!command.success) return { category: null, risky: true, highRisk: false, host };
        const kind = command.data.kind;
        if (kind === "wait" || kind === "close" || kind === "forget")
            return { category: null, risky: false, highRisk: false, host: null };
        const element = typeof fields.element === "string" ? fields.element : "";
        const acts = ["click", "type", "key", "select", "hover"].includes(kind);
        // Signed in as the person: never a plain read, so Auto asks for a new site.
        return {
            category: acts ? null : "open_browser",
            risky: true,
            highRisk: browserHighRisk(command.data, element),
            host,
            inBrowser: true
        };
    }
    // The computer asks per app itself. An action there is left to the tool's
    // own approval, which knows what the window calls the thing acted on.
    if (isComputerTool(name))
        return { category: null, risky: name === COMPUTER_TOOLS.act, highRisk: false, host: null };
    if (name === SERVER_COMMAND_TOOL)
        return { category: "run_commands", risky: true, highRisk: false, host: null };
    if (MEMORY_TOOLS.has(name))
        return { category: null, risky: false, highRisk: false, host: null };
    if (!described) return { category: null, risky: true, highRisk: false, host: null };
    const files = described.category === "files";
    if (!described.writes)
        return { category: files ? "file_read" : null, risky: false, highRisk: false, host: null };
    const sends = described.category === "mail" || described.category === "chat";
    return {
        category: files ? "file_write" : sends ? "send_messages" : null,
        risky: true,
        highRisk: files && described.destructive === true,
        host: null
    };
}

/**
 * The hosts the person approved a card for earlier in this conversation:
 * browser cards with `inBrowser`, page-read cards without, so agreeing to a
 * read never lets Polar act as the person on that site. Pure.
 */
export function hostsApprovedIn(
    messages: readonly ModelMessageLike[],
    inBrowser = false
): Set<string> {
    return approvedKeysIn(messages, (name, input) => {
        const fits = inBrowser ? isBrowserTool(name) : name === READ_TOOL;
        return fits ? callHost(name, input, messages) : null;
    });
}

/** A site to store from an "Always" answer, and what it trusts the site for. */
export interface DomainGrant {
    pattern: string;
    effect: "allow" | "read";
}

/**
 * The sites the person answered "Always" for in the turn in progress, as
 * patterns to store: the host of the call the card was for, read here from
 * the call, so a browser can never name a site of its own. A page-read card
 * trusts the site for reading only. Pure.
 */
export function domainGrantsIn(messages: readonly ModelMessageLike[]): DomainGrant[] {
    const turn = currentTurn(messages);
    const all = partsOf(messages);
    const calls = new Map<string, ContentPart>();
    for (const part of all) {
        if (part.type === "tool-call" && part.toolCallId) calls.set(part.toolCallId, part);
    }
    const requests = new Map<string, string>();
    for (const part of all) {
        if (part.type === "tool-approval-request" && part.approvalId && part.toolCallId)
            requests.set(part.approvalId, part.toolCallId);
    }
    const grants = new Map<string, DomainGrant["effect"]>();
    for (const part of partsOf(turn)) {
        if (part.type !== "tool-approval-response" || !part.approved || !part.approvalId) continue;
        const wide = part.reason === ALWAYS_SUBDOMAINS_REASON;
        if (!wide && part.reason !== ALWAYS_SITE_REASON) continue;
        const call = calls.get(requests.get(part.approvalId) ?? "");
        if (!call?.toolName) continue;
        const host = callHost(call.toolName, call.input, messages);
        const pattern = host ? perm.normalizeDomainPattern(wide ? `*.${host}` : host) : null;
        if (!pattern) continue;
        const effect = call.toolName === READ_TOOL ? "read" : "allow";
        // The same site answered on a browser card and a read card: the wider wins.
        if (grants.get(pattern) !== "allow") grants.set(pattern, effect);
    }
    return [...grants].map(([pattern, effect]) => ({ pattern, effect }));
}

/** One stored form of an input, keys sorted, for comparing two calls. */
function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
        const entries = Object.entries(value as Record<string, unknown>)
            .filter(([, entry]) => entry !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
}

function outputText(output: unknown): string {
    const value = record(output).type ? record(output).value : output;
    if (typeof value === "string") return value;
    const text = record(value).text;
    return typeof text === "string" ? text : JSON.stringify(value ?? null);
}

/**
 * The answer of an identical call that already ran in the turn in progress,
 * or null. Pure.
 */
export function repeatedAnswer(
    name: string,
    input: unknown,
    messages: readonly ModelMessageLike[]
): string | null {
    const parts = partsOf(currentTurn(messages));
    const key = canonical(input ?? {});
    const ids = new Set(
        parts
            .filter(
                (part) =>
                    part.type === "tool-call" &&
                    part.toolName === name &&
                    canonical(part.input ?? {}) === key &&
                    part.toolCallId
            )
            .map((part) => part.toolCallId!)
    );
    if (ids.size === 0) return null;
    const result = parts.find(
        (part) => part.type === "tool-result" && part.toolCallId && ids.has(part.toolCallId)
    );
    return result ? outputText(result.output).slice(0, 2000) : null;
}

export function repeatedText(name: string, answer: string): string {
    return `${name} already ran with exactly this input in this turn and answered: ${answer}\nDo not call it again with the same input. Tell the person what happened, or change the input if it needs something else.`;
}

export const UNNAMED_SITE_TEXT =
    "Not run: the person blocked some sites, so name the site the tab is on (site) and call again.";

/** A browser call on a page it does not name, while some site is blocked. */
function unchecked(name: string, input: unknown, state: perm.PermissionState): boolean {
    if (!isBrowserTool(name) || !state.rules.some((rule) => rule.effect === "deny")) return false;
    const command = commandOf(record(input) as BrowserInput);
    if (!command.success) return false;
    const kind = command.data.kind;
    return kind !== "wait" && kind !== "close" && kind !== "forget";
}

export function blockedText(host: string): string {
    return `The person blocked ${host} in Polar's permissions. Do not try it again; say so, and carry on without it.`;
}

/** Whether a repeated call is held back: changes only, never a command run again on purpose. */
function guardsRepeats(name: string, described: GateTool | undefined): boolean {
    return name !== SERVER_COMMAND_TOOL && described?.writes === true;
}

/** Whether the person's permissions let a call through by themselves: the
 *  mode, an auto-approved kind or a trusted site. Pure. */
export function gateApproves(
    state: perm.PermissionState,
    name: string,
    input: unknown,
    messages: readonly ModelMessageLike[]
): boolean {
    return perm.gateVerdict(state, callKind(name, input, undefined, messages)) === "approved";
}

/** The approvals of a turn under the person's permissions, for every tool named that asks. */
export function gateApproval(
    approval: Partial<Record<string, Approval>>,
    names: readonly string[],
    state: perm.PermissionState,
    described: Readonly<Record<string, GateTool | undefined>>
): Partial<Record<string, Approval>> {
    const out: Partial<Record<string, Approval>> = { ...approval };
    for (const name of new Set(names)) {
        const own = approval[name];
        // A tool with no approval of its own never waits on the person, and
        // an approval function makes the SDK record an automatic approval for
        // every call: those stay without one. A blocked site is refused where
        // the call runs (`withGate`), approval or not.
        if (!own) continue;
        const info = described[name];
        out[name] = async (input, options) => {
            const messages: readonly ModelMessageLike[] = options?.messages ?? [];
            const kind = callKind(name, input, info, messages);
            const verdict = perm.gateVerdict(state, kind);
            // A blocked site is refused where the call runs; no card for it.
            if (verdict === "deny" || verdict === "approved") return "approved";
            if (guardsRepeats(name, info) && repeatedAnswer(name, input, messages) !== null)
                return "approved";
            if (verdict === "ask") return "user-approval";
            if (
                kind.host &&
                !kind.highRisk &&
                hostsApprovedIn(messages, kind.inBrowser === true).has(kind.host)
            )
                return "approved";
            return typeof own === "function" ? own(input, options) : own;
        };
    }
    return out;
}

/** The tools of a turn, refusing a blocked site and an identical change run twice. */
export function withGate<T extends ToolSet>(
    tools: T,
    state: perm.PermissionState,
    described: Readonly<Record<string, GateTool | undefined>>
): T {
    const out: ToolSet = {};
    for (const [name, entry] of Object.entries(tools)) {
        const run = entry.execute;
        if (!run) {
            out[name] = entry;
            continue;
        }
        const info = described[name];
        out[name] = {
            ...entry,
            execute: (input: unknown, options: { messages?: readonly ModelMessageLike[] }) => {
                const messages = options?.messages ?? [];
                const host = callHost(name, input, messages);
                if (host && perm.domainVerdict(state.rules, host) === "deny")
                    return { ok: false, text: blockedText(host) };
                // The tab in front, unnamed: it cannot be checked against a block.
                if (!host && unchecked(name, input, state))
                    return { ok: false, text: UNNAMED_SITE_TEXT };
                if (guardsRepeats(name, info)) {
                    const answer = repeatedAnswer(name, input, messages);
                    if (answer !== null) return { ok: false, text: repeatedText(name, answer) };
                }
                return run(input as never, options as never);
            }
        } as ToolSet[string];
    }
    return out as T;
}
