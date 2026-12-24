/**
 * A space's moderation rules (docs/chat-e2ee-moderation.md): the shape an admin
 * signs, and the pure checks every member's device runs over what it sends and
 * what it opens.
 *
 * The server never runs these over a sealed message - it cannot read one. The
 * record travels to each member as the exact bytes its admin signed
 * (`payload`), and a device applies it only once the signature checks against
 * that admin's logged account key (`space-moderation-client.ts`). Shared by
 * the browser and the server, so it imports nothing either side lacks.
 */

import { z } from "zod";
import { verifyAsAccount } from "@polaris/chat-crypto/hybrid-signature";

/** What a rule does when it matches. */
export const MODERATION_ACTIONS = ["block", "warn", "blur", "report"] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

/** What a rule looks at. */
export const MODERATION_KINDS = ["words", "regex", "links", "files"] as const;
export type ModerationKind = (typeof MODERATION_KINDS)[number];

/** Limits, so one record stays small and every check stays quick. */
export const LIMITS = {
    rules: 30,
    name: 60,
    values: 200,
    value: 80,
    pattern: 200,
    /** Characters of a message a rule reads: past this, the tail is not checked. */
    scanned: 8_000,
    /** Bytes of a signed record. */
    payload: 64 * 1024
} as const;

/** The label a signature is made under, so it can never be a signature over anything else. */
export const SIGNATURE_LABEL = "polaris/chat/space-moderation/v1";

const value = z.string().trim().min(1).max(LIMITS.value);

/**
 * Whether a pattern is one a browser can run on every message without hanging.
 *
 * JavaScript's engine backtracks, so a nested quantifier - `(a+)+`, `(\w*)*`,
 * `(a|aa)+` - can take exponential time on a crafted line. This refuses the
 * known shapes, as substack's safe-regex does by star height: a quantified
 * group that already holds a quantifier or an alternation, and
 * backreferences. It is a heuristic, not a proof; the input is also cut at
 * `LIMITS.scanned` characters.
 */
export function safePattern(pattern: string): boolean {
    if (pattern.length === 0 || pattern.length > LIMITS.pattern) return false;
    if (/\\[1-9]|\\k</.test(pattern)) return false;
    try {
        new RegExp(pattern, "iu");
    } catch {
        return false;
    }
    // Walk the groups: a group that holds a quantifier or `|` and is itself
    // quantified is refused.
    const stack: Array<{ risky: boolean }> = [];
    let lastGroupRisky = false;
    for (let i = 0; i < pattern.length; i++) {
        const char = pattern[i];
        if (char === "\\") {
            i++;
            lastGroupRisky = false;
            continue;
        }
        if (char === "[") {
            const end = pattern.indexOf("]", i + 1);
            if (end === -1) return false;
            i = end;
            lastGroupRisky = false;
            continue;
        }
        if (char === "(") {
            stack.push({ risky: false });
            continue;
        }
        if (char === ")") {
            const group = stack.pop();
            if (!group) return false;
            lastGroupRisky = group.risky;
            if (group.risky && stack.length) stack[stack.length - 1]!.risky = true;
            continue;
        }
        const quantifier = char === "*" || char === "+" || char === "?" || char === "{";
        if (quantifier) {
            if (lastGroupRisky && char !== "?") return false;
            if (stack.length && char !== "?") stack[stack.length - 1]!.risky = true;
            lastGroupRisky = false;
            continue;
        }
        if (char === "|" && stack.length) stack[stack.length - 1]!.risky = true;
        lastGroupRisky = false;
    }
    return stack.length === 0;
}

const matchSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("words"), words: z.array(value).min(1).max(LIMITS.values) }),
    z.object({
        kind: z.literal("regex"),
        pattern: z.string().max(LIMITS.pattern).refine(safePattern, { message: "unsafePattern" })
    }),
    // No host listed means any link at all.
    z.object({ kind: z.literal("links"), hosts: z.array(value).max(LIMITS.values) }),
    z.object({ kind: z.literal("files"), extensions: z.array(value).min(1).max(LIMITS.values) })
]);
export type ModerationMatch = z.infer<typeof matchSchema>;

export const ruleSchema = z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
    name: z.string().trim().min(1).max(LIMITS.name),
    match: matchSchema,
    action: z.enum(MODERATION_ACTIONS)
});
export type ModerationRule = z.infer<typeof ruleSchema>;

/** The signed record. `version` only ever grows, so a device can refuse an older one served back. */
export const policySchema = z.object({
    v: z.literal(1),
    spaceId: z.string().uuid(),
    version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    enabled: z.boolean(),
    issuedAt: z.string().datetime(),
    rules: z.array(ruleSchema).max(LIMITS.rules)
});
export type ModerationPolicy = z.infer<typeof policySchema>;

/** The record as stored and served: the signed bytes and who signed them. */
export const signedPolicySchema = z.object({
    payload: z.string().min(1).max(LIMITS.payload),
    signature: z.string().regex(/^(?:[A-Za-z0-9_-]{86}|[A-Za-z0-9_-]{4498})$/),
    signerId: z.string().uuid(),
    akVersion: z.number().int().min(1)
});
export type SignedPolicy = z.infer<typeof signedPolicySchema>;

/** The bytes a signature covers: the label, a zero byte, then the payload. */
export function signedBytes(payload: string): Uint8Array {
    const encoder = new TextEncoder();
    const label = encoder.encode(SIGNATURE_LABEL);
    const body = encoder.encode(payload);
    const bytes = new Uint8Array(label.length + 1 + body.length);
    bytes.set(label);
    bytes.set(body, label.length + 1);
    return bytes;
}

/** Unpadded base64url to bytes. */
function fromBase64Url(text: string): Uint8Array {
    const binary = atob(
        text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4)
    );
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** Whether `signature` is the account's over `payload`, under its published key (Ed25519 or hybrid). */
export async function verifyPolicySignature(
    signPublicKey: Uint8Array,
    payload: string,
    signature: string
): Promise<boolean> {
    try {
        return await verifyAsAccount(
            new Uint8Array(signPublicKey),
            new Uint8Array(signedBytes(payload)),
            new Uint8Array(fromBase64Url(signature))
        );
    } catch {
        return false;
    }
}

/** The payload for a policy: canonical JSON in the schema's key order. */
export function encodePolicy(policy: ModerationPolicy): string {
    return JSON.stringify(policySchema.parse(policy));
}

/** The policy inside a payload, or null for one that does not parse. */
export function decodePolicy(payload: string): ModerationPolicy | null {
    try {
        const parsed = policySchema.safeParse(JSON.parse(payload));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** Folded for comparison: compatibility forms, case and accents dropped. */
export function fold(text: string): string {
    return text
        .normalize("NFKD")
        .replace(/\p{M}+/gu, "")
        .toLowerCase();
}

/** A listed word as Discord's AutoMod reads one: `*` at either end matches more letters there. */
function wordMatches(entry: string, tokens: readonly string[], folded: string): boolean {
    const term = fold(entry.trim());
    const head = term.startsWith("*");
    const tail = term.endsWith("*") && term.length > 1;
    const core = term.replace(/^\*+|\*+$/g, "");
    if (!core) return false;
    // A phrase is matched in the folded text with word edges around it.
    if (/\s/.test(core)) {
        const at = folded.indexOf(core);
        if (at === -1) return false;
        const before = at === 0 || !/[\p{L}\p{N}]/u.test(folded[at - 1]!);
        const after =
            at + core.length >= folded.length || !/[\p{L}\p{N}]/u.test(folded[at + core.length]!);
        return (head || before) && (tail || after);
    }
    return tokens.some((token) => {
        if (head && tail) return token.includes(core);
        if (head) return token.endsWith(core);
        if (tail) return token.startsWith(core);
        return token === core;
    });
}

const LINK = /\b(?:https?:\/\/|www\.)[^\s<>()"']+/giu;

/** The hosts of the links in some text, lowercase. */
export function linkHosts(text: string): string[] {
    const hosts: string[] = [];
    for (const found of text.matchAll(LINK)) {
        const raw = found[0].startsWith("www.") ? `https://${found[0]}` : found[0];
        try {
            hosts.push(new URL(raw).hostname.toLowerCase().replace(/\.$/, ""));
        } catch {
            // Not an address after all.
        }
    }
    return hosts;
}

const hostMatches = (listed: string, host: string): boolean => {
    const want = listed.trim().toLowerCase().replace(/^\*\./, "").replace(/\.$/, "");
    return host === want || host.endsWith(`.${want}`);
};

const extensionOf = (name: string): string => {
    const dot = name.lastIndexOf(".");
    return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
};

/** What a device checks: the words of a message and the names of its files. */
export interface CheckedMessage {
    readonly text: string;
    readonly fileNames?: readonly string[];
}

export interface Verdict {
    readonly rule: ModerationRule;
    readonly action: ModerationAction;
}

/** Strongest first, so the rule that decides is the one that does the most. */
const RANK: Record<ModerationAction, number> = { block: 0, report: 1, blur: 2, warn: 3 };

function matches(
    rule: ModerationRule,
    message: CheckedMessage,
    folded: string,
    tokens: readonly string[]
): boolean {
    const { match } = rule;
    switch (match.kind) {
        case "words":
            return match.words.some((entry) => wordMatches(entry, tokens, folded));
        case "regex":
            // Re-checked here as well as in the schema: a record is data.
            return (
                safePattern(match.pattern) &&
                new RegExp(match.pattern, "iu").test(message.text.slice(0, LIMITS.scanned))
            );
        case "links": {
            const hosts = linkHosts(message.text.slice(0, LIMITS.scanned));
            if (!hosts.length) return false;
            return (
                match.hosts.length === 0 ||
                hosts.some((host) => match.hosts.some((listed) => hostMatches(listed, host)))
            );
        }
        case "files": {
            const wanted = new Set(
                match.extensions.map((ext) => ext.trim().toLowerCase().replace(/^\./, ""))
            );
            return (message.fileNames ?? []).some((name) => wanted.has(extensionOf(name)));
        }
    }
}

/**
 * The rule a message breaks, the strongest when it breaks several; null when
 * it breaks none or the policy is off.
 */
export function checkMessage(
    policy: ModerationPolicy | null,
    message: CheckedMessage
): Verdict | null {
    if (!policy?.enabled || !policy.rules.length) return null;
    const folded = fold(message.text.slice(0, LIMITS.scanned));
    const tokens = folded.match(/[\p{L}\p{N}]+/gu) ?? [];
    let best: Verdict | null = null;
    for (const rule of policy.rules) {
        if (best && RANK[rule.action] >= RANK[best.action]) continue;
        if (matches(rule, message, folded, tokens)) best = { rule, action: rule.action };
    }
    return best;
}

/** What a receiving device does with a verdict: everything but `warn` folds the message away. */
export const foldsOnReceive = (verdict: Verdict | null): boolean =>
    Boolean(verdict && verdict.action !== "warn");
