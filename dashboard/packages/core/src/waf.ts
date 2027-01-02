/**
 * WAF edge-guard wire format. A route's denylist + require-login rule is carried to
 * the co-located edge guard in the `X-Polaris-Waf` request header, which Traefik
 * stamps onto the request (so a client cannot forge it) via a `headers` middleware
 * chained ahead of the `forwardAuth` guard. Keeping this codec in one place keeps
 * the three producers/consumers (the local router, the remote label builder, and
 * the guard itself) byte-compatible. Node-only (uses Buffer/crypto), so it is
 * imported via "@polaris/core/waf" and never from the client-safe barrel.
 */

import {
    decodeWafProtections,
    encodeWafProtections,
    type WafProtections
} from "./waf-protections.js";
import { expandWafPresets } from "./waf-presets.js";
import { decodeMaintenance, encodeMaintenance, type GuardMaintenance } from "./maintenance.js";
import { decodeGuardPassword, type GuardPassword } from "./service-password.js";
import { cleanFrameAncestors } from "./frame-protection.js";
import {
    createHash,
    createHmac,
    createPublicKey,
    sign as signBytes,
    timingSafeEqual,
    verify as verifyBytes,
    type KeyObject
} from "node:crypto";
import {
    FRAME_RULES_MAX,
    wafCustomRuleSchema,
    wafFrameRuleSchema,
    type WafCustomRule,
    type WafFrameRule,
    type WafPrincipalGrant
} from "./schemas/deploy.js";

/** The per-route rule the guard enforces. Empty denylist, no packs, no custom rules,
 *  no principal lists and no login = a no-op. */
export interface GuardRule {
    readonly deny: readonly string[];
    readonly requireLogin: boolean;
    /**
     * Where the guard sends a visitor to sign in, without a trailing slash.
     *
     * Carried per route rather than read from the guard's own environment, because the
     * environment is written once when the sidecar is deployed and the address Polaris
     * answers on is a setting an operator changes afterwards. A guard that redirected to
     * the address it was born with would send anyone off the LAN to a name that resolves
     * nowhere, which is exactly what the LAN default (`polaris.local`) does.
     *
     * Optional: an edge config written before this existed carries no such key, and the
     * guard falls back to its environment as it always did.
     */
    readonly loginUrl?: string;
    /**
     * One principal list per scope that admitted anybody; a visitor must satisfy every
     * one of them. Empty (the common case) means the login admits any account, which
     * is what `requireLogin` meant before there was anything to narrow it with.
     *
     * Optional on the way in - an edge config written before this existed carries no
     * such key, and its route admits any account exactly as it did - and always
     * present on the way out.
     */
    readonly loginAllowLists?: readonly (readonly WafPrincipalGrant[])[];
    /** Principals refused whatever admits them, unioned across scopes. Checked before
     *  the lists above and never overridden by them. */
    readonly loginDeny?: readonly WafPrincipalGrant[];
    /** Refuse requests whose headers do not hold together as a browser's. Optional on
     *  the way in (an older edge config predates it), always present on the way out. */
    readonly browserIntegrity?: boolean;
    /** Refuse requests whose URL carries a SQL injection payload. Optional on the way
     *  in (an older edge config predates it), always present on the way out. */
    readonly sqlInjectionProtection?: boolean;
    /** Refuse requests whose URL carries a cross-site scripting payload. Separate from
     *  the SQL check above: a scope can arm either on its own. */
    readonly xssProtection?: boolean;
    /** Rewrite email addresses in served HTML. Carried here rather than in a config of
     *  its own so one header describes everything the guard does to a route - but note
     *  it is the only entry the forwardAuth path ignores, because it changes the
     *  response and forwardAuth never sees one. */
    readonly emailObfuscation?: boolean;
    /**
     * Ask every visitor to prove they are running a browser before letting them through
     * - the proof-of-work page, then a signed pass cookie. Set when a service is marked
     * as under attack, by its owner or by the flood check. Optional on the way in (an
     * older edge config predates it) and left out of the header when off, which is the
     * case on essentially every route.
     */
    readonly challenge?: boolean;
    /** The service is off the air on purpose: everybody but the addresses it names
     *  gets its page. Absent on every other route. */
    readonly maintenance?: GuardMaintenance;
    /**
     * Only visitors with a client certificate one of these scopes issued. An empty
     * list admits nobody: it is what a route is given when the edge in front of it
     * cannot ask for one.
     */
    readonly clientCert?: readonly string[];
    /** The scopes whose list of addresses is the service's. Whether anything else is
     *  refused is `protections.knownOnly`. */
    readonly endpointScopes?: readonly string[];
    /** The password every visitor is asked for first (`service-password.ts`). */
    readonly password?: GuardPassword;
    /** The hash of the password that opens a login's route while the Polaris that signs
     *  visitors in cannot be reached, and at no other time. */
    readonly reserve?: string;
    /**
     * Who may show the route's pages in a frame, besides the site itself. Absent means
     * the edge adds no framing protection at all (an operator switched it off);
     * present - even empty - means it does, with these origins allowed. Applied by the
     * guard's proxy, which is the only place that sees the app's own headers - see
     * `protectFrameHeaders`.
     */
    readonly frameAncestors?: readonly string[];
    /**
     * Framing decided per request on top of `frameAncestors` (see `decideFraming`).
     * Only meaningful beside it - with framing protection off there is no list for a
     * rule to add to or override - so it is carried only when that is.
     */
    readonly frameRules?: readonly WafFrameRule[];
    /**
     * The public keys an edge token for this route may be signed with (Ed25519, raw
     * 32 bytes as base64url), current first. Carried in the rule so the edge holds
     * them with the rest of the route's policy and needs no secret to verify a login:
     * present, and only a token signed by one of them is accepted - the shared HMAC
     * secret on the server cannot mint one. Absent on an edge written before this,
     * which keeps verifying the HMAC tokens it always did.
     */
    readonly keys?: readonly string[];
    /**
     * The oldest a login token may be, counted from when it was minted (`iat`), before
     * the visitor is sent to sign in again. Absent means the token's own expiry is the
     * only limit, which is every route that is not a private address.
     *
     * Enforced at the edge rather than trusted to the minting side, because a token
     * minted before the route tightened - a twelve-hour one from when the address only
     * asked for a login - would otherwise keep admitting somebody the address no longer
     * admits, for the rest of its life. A token with no `iat` is too old by definition.
     */
    readonly loginMaxAge?: number;
    /**
     * The route is Polaris's own dashboard. Lets the guard keep the way in open under a
     * reputation verdict (see `reputationSparesPath`): a provider's opinion of a shared
     * address describes other people, and the person on it must still be able to sign
     * in. Left out of the header when false, which is every route but one.
     */
    readonly dashboard?: boolean;
    /** Limits, crawler policies, image protection and the rest of `waf-protections.ts`.
     *  Absent when nothing there is switched on. */
    readonly protections?: WafProtections;
    /** Managed rule-pack ids, expanded to rules on decode. Sending ids rather than
     *  their contents is what keeps this header small: a pack of forty user agents
     *  is four bytes here and is stamped onto every single request to the route.
     *  Optional on the way in, always present on the way out. */
    readonly presets?: readonly string[];
    /** Custom rules in evaluation order, broadest scope first. */
    readonly rules: readonly WafCustomRule[];
    /**
     * The enabled packs, expanded. Kept apart from the operator's own rules rather
     * than appended to them, because a `skip` rule has to be able to name them: "step
     * over the managed rules" is not expressible against one flat list where a pack
     * rule is indistinguishable from a hand-written one. Evaluated after `rules`, which
     * is the same order the single list had, so a custom `allow` still wins.
     *
     * Only ever produced by `decodeGuardRule`; nothing encodes it, since the wire
     * format carries pack ids and expands them on arrival.
     */
    readonly managedRules?: readonly WafCustomRule[];
}

/**
 * Encode a guard rule for the X-Polaris-Waf header (base64 of compact JSON: `d` =
 * denylist, `l` = require-login, `a` = where to sign in, `n` = the principal lists that
 * login admits, `y` = the principals it refuses, `b` = browser integrity, `s` = SQL
 * injection protection, `x` = XSS protection, `e` = email obfuscation, `c` = the
 * browser challenge, `mt` = the maintenance page and who still gets through, `pw` = the password and the paths it leaves open, `f` = the origins allowed to frame the route, present only while
 * framing protection is on, `z` = the protections that are switched on, `fr` = the conditional framing rules, only beside `f` and
 * only when there are any, `ep` = the scopes that list its addresses, `k` = the login's public keys, `rp` = the password for while nobody can sign in, `o` = the route is the dashboard, `p` = pack ids, `r` = custom
 * rules).
 *
 * The login keys are left out entirely when they say nothing, which is the case on
 * essentially every route. They decode to the same empty result either way, and this
 * header is stamped onto every single request to every route on the instance - so a key
 * that would always be there and always say nothing is worth not sending.
 */
export function encodeGuardRule(rule: GuardRule): string {
    const protections = encodeWafProtections(rule.protections);
    const allowLists = (rule.loginAllowLists ?? []).filter((list) => list.length > 0);
    const deny = rule.loginDeny ?? [];
    const loginUrl = rule.requireLogin ? normalizeLoginUrl(rule.loginUrl) : null;
    const clientCert = clientCertOf(rule);
    return Buffer.from(
        JSON.stringify({
            // A guard from before certificates reads only `d`, and so refuses everybody
            // instead of asking nobody. `tc.d` is what `d` really was.
            d: clientCert ? EVERY_ADDRESS : rule.deny,
            ...(clientCert ? { tc: { s: clientCert, d: rule.deny } } : {}),
            l: rule.requireLogin,
            ...(loginUrl ? { a: loginUrl } : {}),
            ...(allowLists.length > 0 ? { n: allowLists.map(encodeGrants) } : {}),
            ...(deny.length > 0 ? { y: encodeGrants(deny) } : {}),
            b: rule.browserIntegrity === true,
            s: rule.sqlInjectionProtection === true,
            x: rule.xssProtection === true,
            e: rule.emailObfuscation === true,
            ...(rule.challenge === true ? { c: true } : {}),
            ...(rule.maintenance ? { mt: encodeMaintenance(rule.maintenance) } : {}),
            // A guard from before passwords reads only `l`, and so asks its visitors to
            // sign in instead of letting everybody through. `r` is what `l` really was.
            ...(rule.password
                ? {
                      l: true,
                      pw: {
                          h: rule.password.hash,
                          ...(rule.password.open.length > 0 ? { o: rule.password.open } : {}),
                          ...(rule.requireLogin ? { r: true } : {})
                      }
                  }
                : {}),
            ...(rule.frameAncestors !== undefined
                ? { f: cleanFrameAncestors(rule.frameAncestors) }
                : {}),
            ...(rule.frameAncestors !== undefined && (rule.frameRules?.length ?? 0) > 0
                ? { fr: rule.frameRules!.slice(0, FRAME_RULES_MAX) }
                : {}),
            ...(rule.requireLogin && (rule.keys?.length ?? 0) > 0 ? { k: rule.keys } : {}),
            ...(rule.requireLogin && rule.reserve ? { rp: rule.reserve } : {}),
            ...(rule.requireLogin && validMaxAge(rule.loginMaxAge) ? { m: rule.loginMaxAge } : {}),
            ...(rule.dashboard === true ? { o: true } : {}),
            ...(protections ? { z: protections } : {}),
            ...(rule.endpointScopes && rule.endpointScopes.length > 0
                ? { ep: rule.endpointScopes }
                : {}),
            p: rule.presets ?? [],
            r: rule.rules
        })
    ).toString("base64");
}

const EVERY_ADDRESS = ["0.0.0.0/0", "::/0"];

/** The scopes whose certificates open the route, or null when none is asked for.
 *  Polaris's own addresses never ask: a lost device would lock its owner out. */
function clientCertOf(rule: GuardRule): readonly string[] | null {
    if (rule.dashboard === true) return null;
    return rule.clientCert ?? (rule.protections?.clientCert ? [] : null);
}

/** `tc` as `encodeGuardRule` wrote it. Anything unreadable leaves `d` standing. */
function decodeClientCert(value: unknown): { scopes: string[]; deny: string[] } | null {
    if (!value || typeof value !== "object") return null;
    const { s, d } = value as { s?: unknown; d?: unknown };
    if (!Array.isArray(s) || !Array.isArray(d)) return null;
    const text = (list: unknown[]) => list.filter((v): v is string => typeof v === "string");
    return { scopes: text(s), deny: text(d) };
}

/** A login max age worth carrying: a whole, positive number of seconds. */
function validMaxAge(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/**
 * Whether a login token is older than its route accepts (`GuardRule.loginMaxAge`), at
 * `now` (unix seconds). A route with no limit accepts any age.
 */
export function loginTooOld(
    token: { readonly iat?: number },
    rule: { readonly loginMaxAge?: number },
    now: number
): boolean {
    if (rule.loginMaxAge === undefined) return false;
    if (token.iat === undefined) return true;
    return now - token.iat > rule.loginMaxAge;
}

/** Grants on the wire: `r` = the principal, `f`/`u` = the window, both left out when
 *  the entry simply applies (which is most of them). */
function encodeGrants(grants: readonly WafPrincipalGrant[]): Record<string, unknown>[] {
    return grants.map((grant) => ({
        r: grant.ref,
        ...(grant.from !== undefined ? { f: grant.from } : {}),
        ...(grant.until !== undefined ? { u: grant.until } : {})
    }));
}

/**
 * An absolute http(s) origin with no trailing slash, or null.
 *
 * Checked rather than trusted because the value ends up in a `Location` header: only
 * Traefik can set the rule header, but a misconfigured address must fail to a login
 * that does not happen rather than to a redirect somewhere unintended.
 */
function normalizeLoginUrl(value: string | undefined): string | null {
    if (!value) return null;
    try {
        const url = new URL(value);
        if (url.protocol !== "http:" && url.protocol !== "https:") return null;
        return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
    } catch {
        return null;
    }
}

const EMPTY_RULE: GuardRule = {
    deny: [],
    requireLogin: false,
    loginAllowLists: [],
    loginDeny: [],
    browserIntegrity: false,
    sqlInjectionProtection: false,
    xssProtection: false,
    emailObfuscation: false,
    challenge: false,
    presets: [],
    rules: [],
    managedRules: []
};
/** Everything a rule can refuse with, for a header that arrived unreadable. Both
 *  injection checks are on here even though the empty rule leaves them off: the empty
 *  rule is "no rule was attached", this one is "a rule was attached and we cannot read
 *  it". */
const FAIL_CLOSED: GuardRule = {
    deny: [],
    requireLogin: true,
    // Empty rather than a list nobody satisfies: an unreadable header should send the
    // visitor to a login, not refuse every account on the instance including the
    // operator on their way to fix it.
    loginAllowLists: [],
    loginDeny: [],
    browserIntegrity: false,
    sqlInjectionProtection: true,
    xssProtection: true,
    emailObfuscation: false,
    challenge: false,
    presets: [],
    rules: [],
    managedRules: []
};

/**
 * Decoded headers, keyed by the header itself.
 *
 * Every request to a route carries the same header - Traefik stamps one constant
 * string - so decoding it per request means base64, JSON.parse and a full Zod
 * re-validation of every rule on the hot path, for a result that cannot have
 * changed. The cache turns that into one Map lookup. It is bounded and evicts in
 * insertion order because the key space is "routes on this edge", not user input:
 * only Traefik can set this header, so it cannot be grown by an attacker.
 */
const DECODED = new Map<string, GuardRule>();
const DECODED_MAX = 256;

/**
 * Decode the X-Polaris-Waf header. Fails closed on a malformed value: a present but
 * unreadable header yields `requireLogin = true` (with an empty denylist), so a
 * corrupted rule demands a login rather than silently dropping protection. An
 * absent header means the guard was reached with no rule attached and is treated as
 * a no-op (the header/forwardAuth pair is only chained when a rule exists).
 *
 * The custom rules are re-validated rather than trusted as shapes: they are executed
 * against every request on the route, and a half-decoded rule would either throw in
 * the guard's hot path or silently match nothing. One unreadable rule is dropped and
 * the rest still run.
 *
 * Rule packs are expanded here into `managedRules`, which the guard runs *after* the
 * operator's own, so a hand-written `allow` still takes precedence over a managed
 * `block` - the pack is the broad policy and the custom rule above it is the
 * exception. They are a separate list rather than appended to `rules` so that a
 * `skip` rule can name them: against one flat list, "step over the managed rules" is
 * not something the walk can tell apart from the rules somebody wrote.
 */
export function decodeGuardRule(header: string | undefined | null): GuardRule {
    if (!header) return EMPTY_RULE;
    const cached = DECODED.get(header);
    if (cached) return cached;

    const decoded = decodeUncached(header);
    if (DECODED.size >= DECODED_MAX) {
        const oldest = DECODED.keys().next();
        if (!oldest.done) DECODED.delete(oldest.value);
    }
    DECODED.set(header, decoded);
    return decoded;
}

function decodeUncached(header: string): GuardRule {
    try {
        const raw: unknown = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
        if (raw && typeof raw === "object") {
            const obj = raw as {
                d?: unknown;
                l?: unknown;
                a?: unknown;
                n?: unknown;
                y?: unknown;
                b?: unknown;
                i?: unknown;
                s?: unknown;
                x?: unknown;
                e?: unknown;
                c?: unknown;
                mt?: unknown;
                pw?: unknown;
                f?: unknown;
                fr?: unknown;
                k?: unknown;
                m?: unknown;
                o?: unknown;
                p?: unknown;
                r?: unknown;
                z?: unknown;
                tc?: unknown;
                ep?: unknown;
                rp?: unknown;
            };
            const cert = decodeClientCert(obj.tc);
            const protections = decodeWafProtections(obj.z);
            const deny = cert
                ? cert.deny
                : Array.isArray(obj.d)
                ? obj.d.filter((v): v is string => typeof v === "string")
                : [];
            const presets = Array.isArray(obj.p)
                ? obj.p.filter((v): v is string => typeof v === "string")
                : [];
            // `i` is the single injection flag the two below were split out of. A route
            // materialized before the split still carries it, and keeps both checks
            // until its edge is rewritten - dropping one silently on upgrade would be a
            // protection removed by a deploy nobody asked to change anything.
            const legacy = obj.i === true;
            // One that cannot be read leaves the login it was written with standing.
            const password = decodeGuardPassword(obj.pw);
            const reserve = decodeGuardPassword({ h: obj.rp })?.hash;
            return {
                deny,
                requireLogin: password
                    ? (obj.pw as { readonly r?: unknown }).r === true
                    : obj.l === true,
                ...(password ? { password } : {}),
                ...(reserve ? { reserve } : {}),
                ...(cert ? { clientCert: cert.scopes } : {}),
                ...(Array.isArray(obj.ep)
                    ? { endpointScopes: obj.ep.filter((v): v is string => typeof v === "string") }
                    : {}),
                loginUrl:
                    normalizeLoginUrl(typeof obj.a === "string" ? obj.a : undefined) ?? undefined,
                loginAllowLists: parsePrincipalLists(obj.n),
                loginDeny: parseGrants(obj.y),
                browserIntegrity: obj.b === true,
                sqlInjectionProtection: obj.s === true || legacy,
                xssProtection: obj.x === true || legacy,
                emailObfuscation: obj.e === true,
                challenge: obj.c === true,
                ...(obj.mt === undefined ? {} : { maintenance: decodeMaintenance(obj.mt) }),
                // Re-validated like the rules: each origin is written into a response
                // header, so one that does not normalize is dropped, never echoed.
                frameAncestors: Array.isArray(obj.f) ? cleanFrameAncestors(obj.f) : undefined,
                ...(Array.isArray(obj.f) && Array.isArray(obj.fr)
                    ? { frameRules: parseFrameRules(obj.fr) }
                    : {}),
                keys: Array.isArray(obj.k)
                    ? obj.k
                          .filter((v): v is string => typeof v === "string" && ED25519_KEY.test(v))
                          .slice(0, 4)
                    : undefined,
                loginMaxAge: validMaxAge(obj.m) ? obj.m : undefined,
                ...(obj.o === true ? { dashboard: true } : {}),
                ...(protections ? { protections } : {}),
                presets,
                rules: parseRules(obj.r),
                managedRules: expandWafPresets(presets)
            };
        }
    } catch {
        // Fall through to the fail-closed default below.
    }
    return FAIL_CLOSED;
}

/**
 * The allowlists that survive decoding, in the order they were encoded.
 *
 * A list that decodes to nothing is dropped rather than kept as an empty one: an empty
 * list would be a constraint no visitor can satisfy, so a garbled entry would lock
 * everyone out of the route instead of leaving the remaining lists to decide. The
 * refusal that matters - the login itself - is carried by `requireLogin` and is not
 * affected either way.
 */
function parsePrincipalLists(value: unknown): WafPrincipalGrant[][] {
    if (!Array.isArray(value)) return [];
    const lists: WafPrincipalGrant[][] = [];
    for (const entry of value) {
        const list = parseGrants(entry);
        if (list.length > 0) lists.push(list);
    }
    return lists;
}

/**
 * The grants that survive decoding.
 *
 * A garbled entry is dropped rather than kept with its window lost: an entry whose
 * expiry failed to decode would go on admitting somebody the operator had already
 * written an end date for, which is the one way this can fail that nobody would notice.
 */
function parseGrants(value: unknown): WafPrincipalGrant[] {
    if (!Array.isArray(value)) return [];
    const grants: WafPrincipalGrant[] = [];
    for (const entry of value) {
        if (!entry || typeof entry !== "object") continue;
        const { r, f, u } = entry as { r?: unknown; f?: unknown; u?: unknown };
        if (typeof r !== "string" || r.length === 0) continue;
        if (
            (f !== undefined && typeof f !== "number") ||
            (u !== undefined && typeof u !== "number")
        )
            continue;
        grants.push({ ref: r, from: f as number | undefined, until: u as number | undefined });
    }
    return grants;
}

export { principalVerdict, type PrincipalVerdict } from "./waf-principals.js";

/** The custom rules that survive validation, in the order they were encoded. */
function parseRules(value: unknown): WafCustomRule[] {
    if (!Array.isArray(value)) return [];
    const rules: WafCustomRule[] = [];
    for (const entry of value) {
        const parsed = wafCustomRuleSchema.safeParse(entry);
        if (parsed.success) rules.push(parsed.data);
    }
    return rules;
}

/** The framing rules that survive validation, at most FRAME_RULES_MAX. Each one's
 *  sites end up in a response header, so an entry that does not parse is dropped. */
function parseFrameRules(value: unknown[]): WafFrameRule[] {
    const rules: WafFrameRule[] = [];
    for (const entry of value) {
        if (rules.length >= FRAME_RULES_MAX) break;
        const parsed = wafFrameRuleSchema.safeParse(entry);
        if (parsed.success) rules.push(parsed.data);
    }
    return rules;
}

/**
 * The upstream a proxied route forwards to, signed.
 *
 * The guard is normally a forwardAuth check and never learns where the request is
 * really going. Email obfuscation changes the response, so for those routes the guard
 * IS the target and Traefik tells it the real upstream in a header - which turns an
 * unsigned header into an open proxy into the server's own network the moment anything
 * lets a client-supplied one through. Traefik's `customRequestHeaders` overwrites a
 * client's value, so that alone would probably hold; "probably" is not the standard
 * for something whose failure mode is arbitrary internal requests, so it is signed
 * with the secret the guard already has.
 */
export function signEdgeOrigin(origin: string, secret: string): string {
    const payload = Buffer.from(origin).toString("base64url");
    return `${payload}.${createHmac("sha256", secret).update(`origin:${payload}`).digest("base64url")}`;
}

/** The upstream from a signed value, or null if it is missing, malformed, tampered
 *  with, or not an http(s) URL. An empty secret is rejected outright, for the same
 *  reason it is in verifyEdgeToken: an empty HMAC key makes any value forgeable. */
export function verifyEdgeOrigin(value: string | undefined | null, secret: string): string | null {
    if (!value || !secret) return null;
    const dot = value.indexOf(".");
    if (dot <= 0 || dot === value.length - 1) return null;
    const payload = value.slice(0, dot);
    const provided = Buffer.from(value.slice(dot + 1));
    const expected = Buffer.from(
        createHmac("sha256", secret).update(`origin:${payload}`).digest("base64url")
    );
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
    try {
        const origin = Buffer.from(payload, "base64url").toString("utf8");
        const url = new URL(origin);
        return url.protocol === "http:" || url.protocol === "https:" ? origin : null;
    } catch {
        return null;
    }
}

/**
 * A signed edge-access token. Polaris mints it after a normal login; the co-located
 * guard verifies it offline with the shared secret, so a logged-in visitor keeps
 * access even while Polaris is down (only minting a NEW token needs Polaris up).
 * `sub` is the user id, `aud` the app hostname the token is valid for (so a token
 * handed to one app can never be replayed against another), `exp` a unix-seconds
 * expiry.
 */
export interface EdgeToken {
    readonly sub: string;
    readonly aud: string;
    readonly exp: number;
    /**
     * When this token was minted, unix seconds.
     *
     * What makes `prn` below correctable. Membership is a statement about a moment,
     * and the guard needs to know which moment in order to tell a token that predates
     * somebody's group change from one that reflects it.
     *
     * Absent on a token minted before this existed; the guard reads that as "older
     * than anything it could be compared against", which sends its holder back for one
     * that can be.
     */
    readonly iat?: number;
    /**
     * The principals this token proves its holder resolved to when it was minted -
     * themselves, their groups, and their roles - so the guard can answer "may THIS
     * account in?" offline, the way it already answers "is this account signed in?".
     *
     * Absent means the token was minted before Polaris carried membership at all. That
     * is not the same as "belongs to nothing", and the guard treats it differently:
     * see `evaluate` in the edge guard, which re-mints instead of refusing.
     *
     * This is a claim about `iat`, not about now. Polaris publishes when each account's
     * membership last moved, so a claim the change has overtaken is spotted at the edge
     * and re-minted - see `membershipStale`. Absent that snapshot the claim still ages
     * out on its own, because the guard will not act on one older than
     * MEMBERSHIP_MAX_AGE_SECONDS when a rule actually names principals.
     */
    readonly prn?: readonly string[];
    /**
     * Until when, in unix seconds, the token still lets its holder in past `exp` - only
     * while the Polaris that would renew it cannot be reached. Absent where it must not:
     * a private address decides on a membership nothing at the edge can take back.
     */
    readonly away?: number;
}

/**
 * How long somebody who signed in keeps their access while Polaris cannot be reached.
 * The list of re-decided accounts goes back exactly this far, so an account shut out
 * before Polaris went away stays out.
 */
export const EDGE_TOKEN_AWAY_SECONDS = 30 * 24 * 60 * 60;

/**
 * How old a token's membership claim may be before a rule that names principals stops
 * acting on it.
 *
 * The backstop, not the mechanism: when the snapshot reaches the edge a change is
 * noticed within seconds, and this only matters where it does not - a server whose
 * guard has no snapshot volume, or one that has not received a fresh file. Half an
 * hour rather than minutes, because the price of aging out is a redirect, and a
 * redirect in the middle of a page's background request is not free.
 *
 * Only routes that actually name principals pay it. Everywhere else a token is worth
 * its full life, which is what keeps this off the overwhelming majority of requests.
 */
export const MEMBERSHIP_MAX_AGE_SECONDS = 30 * 60;

/**
 * How long a minted edge token is valid. After this the visitor re-authenticates,
 * which requires Polaris to be reachable again.
 *
 * While Polaris is not reachable, `EDGE_TOKEN_AWAY_SECONDS` takes over.
 */
export const EDGE_TOKEN_TTL_SECONDS = 12 * 60 * 60;

/** Sign an edge token as `<payload>.<sig>` (HMAC-SHA256 over the payload). Mirrors
 *  the signed-cookie HMAC pattern used elsewhere (access-lock/share/file-request).
 *  `prn` and `iat` are always written, so a token minted by a current Polaris is
 *  always distinguishable from one that predates membership. */
export function signEdgeToken(token: EdgeToken, secret: string): string {
    const payload = edgeTokenPayload(token);
    const sig = createHmac("sha256", secret).update(`edge:${payload}`).digest("base64url");
    return `${payload}.${sig}`;
}

/**
 * Whether Polaris has re-decided this account since the token was minted.
 *
 * `movedAt` (epoch ms) is what Polaris publishes when an account's groups or roles
 * change, when it is banned, or when its sessions are revoked - anything that makes a
 * token's account claim out of date. Absent for essentially every account at any
 * moment, so this costs one Map lookup and answers "no".
 *
 * Asked for EVERY token, not only where a rule names principals, because "this account
 * may no longer come in at all" is not a question about the rule. Before this, revoking
 * somebody's sessions did not reach a service already serving them: the guard verifies
 * tokens offline, and the token outlived the session by hours.
 *
 * A token with no `iat` cannot be compared, so a known change supersedes it.
 */
export function principalsSuperseded(
    token: { readonly iat?: number },
    movedAt: number | null
): boolean {
    if (movedAt === null) return false;
    return token.iat === undefined || movedAt > token.iat * 1000;
}

/**
 * Whether a token's membership claim is too old to decide a rule that names principals,
 * at `now` (unix seconds).
 *
 * The backstop for an edge the snapshot never reaches: without it, a guard with no
 * published stamps would act on whatever membership the token was born with for its
 * whole life. A token with no `iat` carries a claim with no moment attached, which is
 * precisely what cannot be checked, so it is too old by definition.
 */
export function membershipTooOld(token: { readonly iat?: number }, now: number): boolean {
    if (token.iat === undefined) return true;
    return now - token.iat > MEMBERSHIP_MAX_AGE_SECONDS;
}

/** A raw Ed25519 public key as the rule carries it: 32 bytes, base64url. */
const ED25519_KEY = /^[A-Za-z0-9_-]{43}$/;

/** What marks a token as Ed25519-signed rather than HMAC-signed. */
const ED25519_PREFIX = "e.";

/** The payload both kinds of token sign, written the same way by both. */
function edgeTokenPayload(token: EdgeToken): string {
    return Buffer.from(
        JSON.stringify({
            sub: token.sub,
            aud: token.aud,
            exp: token.exp,
            iat: token.iat ?? Math.floor(Date.now() / 1000),
            prn: token.prn ?? [],
            ...(token.away === undefined ? {} : { away: token.away })
        })
    ).toString("base64url");
}

/**
 * Sign an edge token with Polaris's private Ed25519 key, as `e.<payload>.<sig>`.
 *
 * The edge verifies it with the public half carried in the route's rule, so the
 * servers running the edge hold nothing that can mint one - unlike the HMAC token,
 * whose secret every guard has to be given.
 */
export function signEdgeTokenEd25519(token: EdgeToken, privateKey: KeyObject): string {
    const payload = edgeTokenPayload(token);
    const sig = signBytes(null, Buffer.from(`edge:${payload}`), privateKey).toString("base64url");
    return `${ED25519_PREFIX}${payload}.${sig}`;
}

/** Public keys by their encoded form, so a request does not rebuild one. Bounded: the
 *  key space is the keys Polaris has published, a handful at most. */
const PUBLIC_KEYS = new Map<string, KeyObject | null>();

function publicKey(encoded: string): KeyObject | null {
    const known = PUBLIC_KEYS.get(encoded);
    if (known !== undefined) return known;
    let key: KeyObject | null = null;
    try {
        key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: encoded }, format: "jwk" });
    } catch {
        key = null;
    }
    if (PUBLIC_KEYS.size >= 16) PUBLIC_KEYS.clear();
    PUBLIC_KEYS.set(encoded, key);
    return key;
}

/** The fields of a verified payload, or null. Shared by both signatures. */
function readEdgePayload(
    payload: string,
    now: number,
    audience: string | undefined,
    away: boolean
): EdgeToken | null {
    try {
        const raw: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
        if (raw && typeof raw === "object") {
            const obj = raw as {
                sub?: unknown;
                aud?: unknown;
                exp?: unknown;
                iat?: unknown;
                prn?: unknown;
                away?: unknown;
            };
            const until = typeof obj.away === "number" ? obj.away : undefined;
            if (
                typeof obj.sub === "string" &&
                typeof obj.aud === "string" &&
                typeof obj.exp === "number" &&
                (obj.exp > now || (away && until !== undefined && until > now)) &&
                (audience === undefined || obj.aud === audience)
            ) {
                // Left undefined when the payload carries none, which is how a token from
                // before membership stays recognizable as one.
                const prn = Array.isArray(obj.prn)
                    ? obj.prn.filter((v): v is string => typeof v === "string")
                    : undefined;
                const iat = typeof obj.iat === "number" ? obj.iat : undefined;
                return { sub: obj.sub, aud: obj.aud, exp: obj.exp, iat, prn, away: until };
            }
        }
    } catch {
        // Fall through to null (invalid payload).
    }
    return null;
}

/**
 * Verify an edge token against what the route trusts.
 *
 * A route whose rule carries public keys accepts ONLY a token one of them signed:
 * the HMAC secret is on every server running a guard, so a token it signed proves
 * nothing to a route that can do better. A route without keys (an edge written
 * before them) keeps verifying HMAC tokens with the shared secret. Never throws.
 */
export function verifyEdgeTokenFor(
    value: string | undefined | null,
    trust: { readonly secret: string; readonly keys?: readonly string[] },
    now: number,
    audience?: string,
    /** Whether Polaris is known to be out of reach, which is when `away` counts. */
    away = false
): EdgeToken | null {
    const keys = trust.keys ?? [];
    if (keys.length === 0) return verifyEdgeToken(value, trust.secret, now, audience, away);
    if (!value || !value.startsWith(ED25519_PREFIX)) return null;
    const body = value.slice(ED25519_PREFIX.length);
    const dot = body.indexOf(".");
    if (dot <= 0 || dot === body.length - 1) return null;
    const payload = body.slice(0, dot);
    const sig = Buffer.from(body.slice(dot + 1), "base64url");
    const data = Buffer.from(`edge:${payload}`);
    const trusted = keys.some((encoded) => {
        const key = publicKey(encoded);
        try {
            return key !== null && verifyBytes(null, data, key, sig);
        } catch {
            return false;
        }
    });
    return trusted ? readEdgePayload(payload, now, audience, away) : null;
}

/**
 * Verify an edge token constant-time, check its expiry against `now` (unix seconds),
 * and (when `audience` is given) that its `aud` matches the requesting host. Returns
 * the token on success, or null if it is missing, malformed, tampered, expired, or
 * bound to a different host. An empty secret is rejected outright - an empty HMAC key
 * makes the MAC publicly computable, so any token would forge, so a guard with no
 * secret configured must trust nothing and fail closed. Never throws.
 */
export function verifyEdgeToken(
    value: string | undefined | null,
    secret: string,
    now: number,
    audience?: string,
    away = false
): EdgeToken | null {
    if (!value || !secret) return null;
    const dot = value.indexOf(".");
    if (dot <= 0 || dot === value.length - 1) return null;
    const payload = value.slice(0, dot);
    const provided = Buffer.from(value.slice(dot + 1));
    const expected = Buffer.from(
        createHmac("sha256", secret).update(`edge:${payload}`).digest("base64url")
    );
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
    return readEdgePayload(payload, now, audience, away);
}

/* -------------------------------------------------------------------------- */
/* The browser challenge                                                       */
/* -------------------------------------------------------------------------- */

/** The cookie a solved challenge is kept in, on the app's own domain. */
export const EDGE_PASS_COOKIE = "polaris.pass";

/**
 * How much work a visitor's browser does before it is let through: the number of
 * leading zero bits the hash of the puzzle and its answer must have.
 *
 * Sixteen is about 65 thousand hashes, which a phone does in well under a second and
 * which makes every request from a script that does not run the page cost the same.
 * The point is not that the work is expensive for one visitor, it is that it cannot be
 * skipped - a flood of plain HTTP requests carries no pass and gets nothing but the
 * page back.
 */
export const EDGE_CHALLENGE_BITS = 16;

/** How long a pass lasts before the visitor is asked again. */
export const EDGE_PASS_TTL_SECONDS = 30 * 60;

/** What a puzzle carries, signed: the host and address it is for, when it was issued,
 *  how hard it is, and a random nonce so no two are alike. */
interface ChallengePayload {
    readonly h: string;
    readonly a: string;
    readonly i: number;
    readonly b: number;
    readonly n: string;
}

/**
 * Issue a puzzle for one visitor to one host.
 *
 * Bound to the address the firewall judged as well as to the host, so a pass solved
 * once cannot be handed round a botnet: every address has to do its own work. A
 * visitor whose address changes is simply asked again. Signed, so the difficulty and
 * the binding are the guard's and not the visitor's to choose.
 */
export function issueEdgeChallenge(
    input: { host: string; ip: string | null; now: number; nonce: string; bits?: number },
    secret: string
): string {
    const payload: ChallengePayload = {
        h: input.host.toLowerCase(),
        a: input.ip ?? "",
        i: input.now,
        b: input.bits ?? EDGE_CHALLENGE_BITS,
        n: input.nonce
    };
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${body}.${createHmac("sha256", secret).update(`challenge:${body}`).digest("base64url")}`;
}

/** Leading zero bits of a hash, stopping at the first set bit. */
function leadingZeroBits(digest: Buffer): number {
    let bits = 0;
    for (const byte of digest) {
        if (byte === 0) {
            bits += 8;
            continue;
        }
        return bits + Math.clz32(byte) - 24;
    }
    return bits;
}

/**
 * Whether `counter` answers `challenge` at `bits` of difficulty: SHA-256 of
 * `<challenge>:<counter>` starts with that many zero bits. The page computes exactly
 * this, so the two must never drift - which is why the tests run the page's own
 * solver against this check.
 */
export function edgeChallengeAnswered(challenge: string, counter: string, bits: number): boolean {
    if (!/^\d{1,12}$/.test(counter)) return false;
    return leadingZeroBits(createHash("sha256").update(`${challenge}:${counter}`).digest()) >= bits;
}

/**
 * Whether a pass cookie lets this request through.
 *
 * The cookie is the puzzle the guard issued followed by the visitor's answer. Checked
 * in the cheapest order - shape, signature, binding, age - and the hash last, because
 * a forged or stale cookie should cost the guard nothing. An empty secret is refused
 * outright, like every other signed value here.
 */
export function verifyEdgePass(
    value: string | undefined | null,
    secret: string,
    now: number,
    host: string | undefined,
    ip: string | null,
    /** How long the route lets a passed check last. */
    lasts: number = EDGE_PASS_TTL_SECONDS
): boolean {
    if (!value || !secret || !host) return false;
    const cut = value.lastIndexOf(".");
    if (cut <= 0) return false;
    const challenge = value.slice(0, cut);
    const counter = value.slice(cut + 1);
    const dot = challenge.indexOf(".");
    if (dot <= 0 || dot === challenge.length - 1) return false;
    const body = challenge.slice(0, dot);
    const provided = Buffer.from(challenge.slice(dot + 1));
    const expected = Buffer.from(
        createHmac("sha256", secret).update(`challenge:${body}`).digest("base64url")
    );
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return false;
    let payload: Partial<ChallengePayload>;
    try {
        payload = JSON.parse(
            Buffer.from(body, "base64url").toString("utf8")
        ) as Partial<ChallengePayload>;
    } catch {
        return false;
    }
    if (typeof payload.h !== "string" || payload.h !== host.toLowerCase()) return false;
    if (typeof payload.a !== "string" || payload.a !== (ip ?? "")) return false;
    if (
        typeof payload.i !== "number" ||
        payload.i > now ||
        now - payload.i >= lasts
    )
        return false;
    if (typeof payload.b !== "number" || payload.b < 1 || payload.b > 32) return false;
    return edgeChallengeAnswered(challenge, counter, payload.b);
}

/* -------------------------------------------------------------------------- */
/* The password                                                                */
/* -------------------------------------------------------------------------- */

/** The cookie a right password is kept in, on the app's own domain. */
export const EDGE_PASSWORD_COOKIE = "polaris.access";

/** The same, for the password asked while nobody can sign in: a cookie of its own, so a
 *  route with both keeps both. */
export const EDGE_RESERVE_COOKIE = "polaris.reserve";

/** How long a visitor who gave it is not asked again. */
export const EDGE_PASSWORD_TTL_SECONDS = 7 * 24 * 60 * 60;

function passwordSeal(until: string, hash: string, host: string, secret: string): string {
    return createHmac("sha256", secret)
        .update(`password:${host.toLowerCase()}:${until}:${hash}`)
        .digest("base64url");
}

/**
 * The proof a link carries that opens one host without its password, until a moment.
 *
 * Sealed with the password's own hash, which only Polaris and the guard asking for it
 * hold: every server's guard can check it, and a new password ends every link given out.
 */
export function issuePasswordLink(input: {
    readonly hash: string;
    readonly host: string;
    readonly until: number;
}): string {
    const until = String(Math.floor(input.until));
    return `${until}.${passwordSeal(until, "link", input.host, input.hash)}`;
}

/** When a link's proof ends, or null when it is not one for this host and password. */
export function verifyPasswordLink(
    value: string,
    input: { readonly hash: string; readonly host: string; readonly now: number }
): number | null {
    const [until = "", seal = "", ...rest] = value.split(".");
    if (rest.length > 0 || !/^\d{1,12}$/.test(until)) return null;
    const provided = Buffer.from(seal);
    const expected = Buffer.from(passwordSeal(until, "link", input.host, input.hash));
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
    return Number(until) > input.now ? Number(until) : null;
}

/** What the cookie holds: when it ends, sealed to this host and to this password, so
 *  changing the password asks everybody again. */
export function issueEdgePassword(
    input: {
        readonly hash: string;
        readonly host: string;
        readonly now: number;
        /** Seconds it lasts: a link's own, or the usual. */
        readonly lasts?: number;
    },
    secret: string
): string {
    const until = String(input.now + (input.lasts ?? EDGE_PASSWORD_TTL_SECONDS));
    return `${until}.${passwordSeal(until, input.hash, input.host, secret)}`;
}

/** Whether the cookie says this visitor already gave this host's password. */
export function verifyEdgePassword(
    value: string | undefined | null,
    input: { readonly hash: string; readonly host: string; readonly now: number },
    secret: string
): boolean {
    if (!value || !secret) return false;
    const [until = "", seal = "", ...rest] = value.split(".");
    if (rest.length > 0 || !/^\d{1,12}$/.test(until)) return false;
    const provided = Buffer.from(seal);
    const expected = Buffer.from(passwordSeal(until, input.hash, input.host, secret));
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return false;
    return Number(until) > input.now;
}

/* -------------------------------------------------------------------------- */
/* Apps on the tailnet                                                         */
/* -------------------------------------------------------------------------- */

/** The guard path Traefik asks for the cookies an app on the tailnet is handed. */
export const TAILNET_COOKIES_PATH = "/tailnet-cookies";

/** The cookies the edge itself sets on an app's behalf: the challenge pass, the copy a
 *  visitor sticks to (`STICKY_COOKIE`) and the release a canary visitor stays on. */
const EDGE_APP_COOKIES: ReadonlySet<string> = new Set([
    EDGE_PASS_COOKIE,
    EDGE_PASSWORD_COOKIE,
    "polaris_lb",
    "polaris_release"
]);

/** The dashboard's cookies that do not carry its prefix. */
const DASHBOARD_COOKIES: ReadonlySet<string> = new Set(["gh_manifest_state"]);

/**
 * The Cookie header an app reached on the operator's tailnet may see, or null for none.
 *
 * Every app there answers on the dashboard's own ts.net name, one port each, and a
 * browser does not keep cookies apart by port: without this, the dashboard's session
 * would go out with every request to every app. Dropped are the dashboard's cookies -
 * every name under the `polaris` prefix, whatever `__Secure-`/`__Host-` it carries,
 * except the edge's own - and everything else is the app's.
 */
export function tailnetAppCookies(header: string | undefined | null): string | null {
    if (!header) return null;
    const kept = header
        .split(";")
        .map((part) => part.trim())
        .filter((part) => {
            if (part === "") return false;
            const eq = part.indexOf("=");
            const name = (eq < 0 ? part : part.slice(0, eq)).trim();
            const stem = name.replace(/^__(secure|host)-/i, "");
            if (EDGE_APP_COOKIES.has(stem)) return true;
            return !stem.toLowerCase().startsWith("polaris") && !DASHBOARD_COOKIES.has(stem);
        });
    return kept.length > 0 ? kept.join("; ") : null;
}

export * from "./waf-block-log.js";
