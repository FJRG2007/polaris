/**
 * Pure WAF decision for the edge guard. Traefik forwardAuth calls the guard for
 * every request to a protected route; this function turns the forwarded request
 * headers into an allow (200) / block (403) / login-redirect (302) decision. It is
 * intentionally I/O-free and deterministic so it can be unit-tested exhaustively -
 * the HTTP wrapper in server.ts only marshals headers in and a status out.
 *
 * The per-route rule (denylist, custom rules, injection protection, require-login)
 * arrives in the `X-Polaris-Waf` header, which a Traefik `headers` middleware stamps
 * on the request, so a client cannot forge it. Deny is checked first: a denied IP is blocked even if
 * logged in. The custom rules run next, in order, and the first one to match decides
 * - which is what lets a narrow `allow` sit above a broad `block` without the two
 * contradicting each other.
 *
 * Require-login uses a cross-domain handoff, because Polaris (which owns the login
 * session) and the app usually sit on different domains and cannot share a cookie:
 *   1. No valid token -> 302 to Polaris `/edge/authorize?redirect=<original>`.
 *   2. Polaris signs a host-bound token and 302s back to the app's `/edge/callback`.
 *   3. The guard sees `/edge/callback`, verifies the token, and 302s to the original
 *      URL with a same-domain `Set-Cookie`. Subsequent requests carry the cookie and
 *      are verified offline - so access survives a Polaris outage until the token
 *      expires. The token is bound to the app host (`aud`), so it cannot be replayed
 *      against another app even if it leaks via the callback URL.
 *
 * A rule can also name WHO the login admits and who it refuses, each entry optionally
 * only within a window, and the token carries the principals its holder resolved to -
 * so that question is answered offline as well, against this guard's own clock. It is a
 * refusal rather than another trip to Polaris: Polaris decides from the live rule and
 * the guard from the rule its edge was last written with, and on a remote server those
 * two can disagree until the next deploy - so bouncing a rejected visitor back to
 * Polaris would have it mint a token the guard rejects again, forever. The one exception
 * is a token from before principals existed, which proves nothing about membership and
 * cannot loop because what it is sent back for is precisely the field it lacks.
 *
 * Where the login lives comes from the rule too, for the same reason: this sidecar's
 * environment is written when it is deployed and cannot follow a domain configured
 * afterwards.
 *
 * While that Polaris cannot be reached, nothing here fails open and nothing waits on
 * it. A visitor with a valid token keeps their access until its hard expiry - the
 * membership backstop, which would otherwise send them away to refresh a claim nobody
 * can refresh, stands down - and a visitor who needs to sign in, or whose account
 * Polaris re-decided (a revoked session, a membership change, a ban: all in the
 * snapshot on disk), gets the page saying sign-in is unavailable instead of a redirect
 * to a login that does not answer.
 */

import { createHash } from "node:crypto";
import type { AddressPlaces } from "./places.js";
import {
    browserIntegrityFailure,
    endpointAlwaysOpen,
    evaluateWafRules,
    heldByMaintenance,
    injectionFailure,
    ipAllowed,
    isPageRequest,
    isPolarisOwnPath,
    isStaticAssetPath,
    passwordLeavesOpen,
    takePasswordLink,
    reputationSparesPath,
    signInLiftsBan,
    automationSign,
    crawlerKind,
    hotlinkedFrom,
    isLoginAttempt,
    rateLimitCounts,
    rateSubject,
    type GuardMaintenance,
    type GuardPassword,
    type RateCounter,
    type SessionWatch,
    type WafBlockCause,
    type WafCustomRule,
    type WafIntelEntry,
    type WafIntelIndex,
    type WafProtections,
    type WafRequestFacts
} from "@polaris/core";
import {
    decodeGuardRule,
    EDGE_CHALLENGE_BITS,
    EDGE_PASS_COOKIE,
    EDGE_PASS_TTL_SECONDS,
    EDGE_PASSWORD_COOKIE,
    EDGE_PASSWORD_TTL_SECONDS,
    EDGE_RESERVE_COOKIE,
    issueEdgeChallenge,
    issueEdgePassword,
    loginTooOld,
    membershipTooOld,
    principalVerdict,
    principalsSuperseded,
    verifyEdgePass,
    verifyEdgePassword,
    verifyPasswordLink,
    verifyEdgeTokenFor,
    type GuardRule
} from "@polaris/core/waf";

/** Polaris's sign-in page, relative to where Polaris answers. */
const SIGN_IN_PAGE = "/oauth/login";

/** True when the visitor holds a valid pass from the browser check, else the
 *  challenge to solve for one. */
function passesChallenge(
    cfg: GuardConfig,
    req: GuardRequest,
    host: string,
    lasts: number,
    /** Only a check passed from then on counts, in unix seconds. */
    since = 0
): true | GuardDecision {
    const secret = cfg.challengeSecret || cfg.secret;
    const ip = clientIp(req.forwardedFor);
    const held = readCookie(req.cookie, EDGE_PASS_COOKIE);
    if (verifyEdgePass(held, secret, cfg.now, host, ip, Math.min(lasts, cfg.now - since + 1))) {
        return true;
    }
    return {
        status: 503,
        challenge: issueEdgeChallenge({ host, ip, now: cfg.now, nonce: cfg.nonce ?? "" }, secret),
        bits: EDGE_CHALLENGE_BITS,
        lasts
    };
}

/** The cookie for a visitor who just gave the right password, or came by a link. */
export function passwordCookie(
    cfg: GuardConfig,
    req: GuardRequest,
    password: GuardPassword,
    lasts: number = EDGE_PASSWORD_TTL_SECONDS,
    name: string = EDGE_PASSWORD_COOKIE
): string {
    const value = issueEdgePassword(
        { hash: password.hash, host: req.forwardedHost ?? "", now: cfg.now, lasts },
        cfg.challengeSecret || cfg.secret
    );
    const secure = (req.forwardedProto || "https") === "https";
    return buildCookie(name, value, secure, lasts);
}

/** Path (on the app's own domain) the login handoff returns to. */
const CALLBACK_PATH = "/edge/callback";

/** What almost every request skips, which is nothing. Shared so the common path
 *  allocates no set at all. */
const EMPTY_SKIP: ReadonlySet<string> = new Set();

/** The forwarded request facts the guard decides on (all from Traefik headers). */
export interface GuardRequest {
    readonly wafHeader?: string;
    readonly forwardedFor?: string;
    readonly forwardedProto?: string;
    readonly forwardedHost?: string;
    readonly forwardedUri?: string;
    readonly forwardedMethod?: string;
    readonly userAgent?: string;
    /** Read only by the browser integrity check, which is about the shape of the
     *  request rather than about what it asked for. */
    readonly accept?: string;
    readonly acceptLanguage?: string;
    readonly acceptEncoding?: string;
    readonly cookie?: string;
    /** The page that asked, for the image protection. */
    readonly referer?: string;
    /** Any other header, for a rule that names one. */
    readonly headerOf?: (name: string) => string | undefined;
}

export interface GuardConfig {
    /** Shared HMAC secret (POLARIS_AUTH_SECRET) used to verify edge tokens. */
    readonly secret: string;
    /** Fallback Polaris base URL for a login redirect (e.g. https://polaris), used only
     *  when the route's own rule does not carry one - see `loginRedirect`. */
    readonly authorizeUrl: string;
    /** Edge-token cookie name (e.g. "polaris.edge"). */
    readonly cookieName: string;
    /** Current time in unix seconds (injected for deterministic tests). */
    readonly now: number;
    /** Bans, Tor exits and flagged addresses, held in memory. Omitted in tests that
     *  are not about it, which is the same as an empty list. */
    readonly intel?: WafIntelIndex;
    /** Country and network of an address, from files held in memory. */
    readonly places?: AddressPlaces;
    /**
     * What the browser challenge signs with. The shared secret when there is one; a
     * key made when this process started when there is not, so a guard deployed without
     * the secret still challenges - its passes only stop working when it restarts, and
     * a visitor is then simply asked again.
     */
    readonly challengeSecret?: string;
    /** A fresh random value per request, for the puzzle it may issue. Injected so this
     *  function stays deterministic under test. */
    readonly nonce?: string;
    /**
     * Whether the Polaris at a login address is answering: false when it is known not
     * to be, null or true otherwise. Omitted is "assume it is", which is what every
     * guard did before this existed. See `control-plane.ts`.
     */
    readonly controlPlane?: (base: string) => boolean | null;
    /** What the limits count in. Omitted where nothing is counted. */
    readonly limiter?: RateCounter;
    /** How each visitor has been moving around. Absent in a decision that is a repeat. */
    readonly sessions?: SessionWatch;
    /** The hash of the route's password this very request has presented the right one for. */
    readonly passwordGiven?: string;
}

export type GuardDecision =
    | { readonly status: 200 }
    | {
          readonly status: 403;
          readonly reason: string;
          /** What the visitor is told, as a code (`waf-block-cause.ts`). Absent is
           *  the generic sentence, which is what every block not listed there gets. */
          readonly cause?: WafBlockCause;
          /** The operator's own words, for a `custom` cause. */
          readonly message?: string;
          /** When a timed ban lifts, epoch ms, for the page to state. */
          readonly until?: number | null;
          /** For a ban the visitor can get out of: when it lifts by itself (epoch
           *  ms), and where to sign in to lift it now. Absent for every other block. */
          readonly release?: { readonly until: number | null; readonly signIn: string | null };
          /** For a signed-in account the rule does not let in: where on Polaris the
           *  visitor picks another account on their browser. Absent for every other
           *  block, and while that Polaris is down. */
          readonly switchAccount?: string;
          /** Too many requests rather than a request that is refused for what it is. */
          readonly limited?: true;
          /** A refused crawler that is to be kept busy (`maze.ts`). Read only where the
           *  guard answers itself; elsewhere it is an ordinary refusal. */
          readonly maze?: true;
      }
    | { readonly status: 302; readonly location: string; readonly setCookie?: string }
    | {
          readonly status: 503;
          readonly challenge: string;
          readonly bits: number;
          /** Seconds the passed check is good for. */
          readonly lasts: number;
      }
    | { readonly status: 503; readonly maintenance: GuardMaintenance }
    | { readonly status: 503; readonly signInUnavailable: true }
    /** The route's password is needed. `password-gate.ts` decides what was presented. */
    | {
          readonly status: 401;
          readonly password: GuardPassword;
          /** It is the one for while nobody can sign in. */
          readonly reserve?: true;
      };

/** The originating client IP as Traefik forwarded it (leftmost X-Forwarded-For).
 *  Exported because the block page shows the visitor the same address the rules were
 *  judged against, and it has to be the same one. */
export function clientIp(forwardedFor: string | undefined): string | null {
    if (!forwardedFor) return null;
    const first = forwardedFor.split(",")[0]?.trim();
    return first && first.length > 0 ? first : null;
}

/** Extract one cookie value from a Cookie header, or undefined if absent. */
function readCookie(header: string | undefined, name: string): string | undefined {
    if (!header) return undefined;
    for (const part of header.split(";")) {
        const eq = part.indexOf("=");
        if (eq < 0) continue;
        if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
    }
    return undefined;
}

/** Parse the forwarded request URI against its own origin. Null if unparseable. */
function parseUri(uri: string | undefined, proto: string, host: string | undefined): URL | null {
    if (!uri || !host) return null;
    try {
        return new URL(uri, `${proto}://${host}`);
    } catch {
        return null;
    }
}

/** The facts a rule condition reads, from the forwarded request. Shared by the custom
 *  rules here and the proxy's framing rules, so both judge the same request. */
export function requestFacts(
    req: GuardRequest,
    cfg?: Pick<GuardConfig, "intel" | "places">,
    endpointScopes: readonly string[] = []
): WafRequestFacts {
    const proto = req.forwardedProto || "https";
    const host = req.forwardedHost;
    const uri = parseUri(req.forwardedUri, proto, host);
    const ip = clientIp(req.forwardedFor);
    const path = uri?.pathname ?? req.forwardedUri ?? null;
    return {
        ip,
        host,
        path,
        method: req.forwardedMethod,
        userAgent: req.userAgent,
        query: uri?.search.replace(/^\?/, "") ?? null,
        accept: req.accept,
        acceptLanguage: req.acceptLanguage,
        acceptEncoding: req.acceptEncoding,
        referer: req.referer,
        header: req.headerOf,
        country: () => (ip ? cfg?.places?.country(ip) : null),
        asn: () => (ip ? cfg?.places?.asn(ip) : null),
        onList: (id) => cfg?.intel?.onList(id, ip) ?? null,
        label: () => {
            for (const scope of endpointScopes) {
                const label = cfg?.intel?.endpoint(scope, req.forwardedMethod, path)?.label;
                if (label) return label;
            }
            return null;
        }
    };
}

/**
 * A request nothing refused, for an address the service does not list. Asked last, so the
 * login, the browser check and the password have already had the addresses they use.
 * A scope whose list has not arrived lets it on: this narrows what can be reached, and
 * must not be what takes a service down.
 */
function unlisted(rule: GuardRule, req: GuardRequest, cfg: GuardConfig): GuardDecision | null {
    const scopes = rule.endpointScopes ?? [];
    // The form that carries the password is posted to whatever page asked for it.
    if (rule.protections?.knownOnly !== true || scopes.length === 0 || cfg.passwordGiven !== undefined)
        return null;
    const { method, path } = requestFacts(req);
    if (endpointAlwaysOpen(path)) return null;
    for (const scope of scopes) {
        const match = cfg.intel?.endpoint(scope, method, path) ?? null;
        if (match === null || match.known) return null;
    }
    return { status: 403, reason: "address not listed", cause: "unknown_address" };
}

/** The absolute original URL of the request (for the post-login return trip). */
function originalUrl(req: GuardRequest, proto: string): string | undefined {
    return req.forwardedHost
        ? `${proto}://${req.forwardedHost}${req.forwardedUri ?? "/"}`
        : undefined;
}

/**
 * Build the Polaris login URL to redirect an unauthenticated visitor to.
 *
 * The route's own rule says where Polaris answers, and the environment is only the
 * fallback for an edge written before rules carried it. That order matters: the
 * environment is set when this sidecar is deployed and defaults to the LAN name, so a
 * guard trusting it would send anyone off the network to `polaris.local` - a name that
 * resolves on that network and nowhere else, which is a login the visitor can never
 * reach. The rule is rewritten whenever routes are published, so it follows the address
 * the operator actually configured.
 */
function loginRedirect(
    cfg: GuardConfig,
    req: GuardRequest,
    proto: string,
    rule: GuardRule,
    returnTo = originalUrl(req, proto)
): string {
    const base = rule.loginUrl ?? cfg.authorizeUrl;
    return `${base}/edge/authorize?redirect=${encodeURIComponent(returnTo ?? base)}`;
}

/** The Polaris a route signs visitors in through, as `loginRedirect` resolves it. */
function loginBase(cfg: GuardConfig, rule: GuardRule): string {
    return rule.loginUrl ?? cfg.authorizeUrl;
}

/** Whether that Polaris is known to be unreachable right now. Unknown is not down. */
function signInDown(cfg: GuardConfig, rule: GuardRule): boolean {
    const base = loginBase(cfg, rule);
    return base !== "" && cfg.controlPlane?.(base) === false;
}

/**
 * Send a visitor to sign in - or, when the Polaris that would do it is down, ask for the
 * route's reserve password where it has one, and otherwise refuse with the page that says
 * so. A protected route stays protected: only the right password admits.
 */
function signIn(
    cfg: GuardConfig,
    req: GuardRequest,
    proto: string,
    rule: GuardRule,
    returnTo?: string
): GuardDecision {
    if (signInDown(cfg, rule)) {
        if (!rule.reserve) return { status: 503, signInUnavailable: true };
        const held =
            cfg.passwordGiven === rule.reserve ||
            verifyEdgePassword(
                readCookie(req.cookie, EDGE_RESERVE_COOKIE),
                { hash: rule.reserve, host: req.forwardedHost ?? "", now: cfg.now },
                cfg.challengeSecret || cfg.secret
            );
        if (held) return { status: 200 };
        return { status: 401, password: { hash: rule.reserve, open: [] }, reserve: true };
    }
    return { status: 302, location: loginRedirect(cfg, req, proto, rule, returnTo) };
}

/**
 * Confine a post-login redirect to the app's own host, so the guard is never an
 * open redirector. Falls back to the app root.
 *
 * Never back to the callback itself: a return trip to `/edge/callback` replays
 * whatever token that URL carried, and once it has expired the callback sends the
 * visitor round the login again with the same return trip - a loop no fresh token
 * can end, because the fresh one is spent on the way to the stale one.
 */
function sameHostRedirect(target: string | null, proto: string, host: string): string {
    if (target) {
        try {
            const url = new URL(target);
            if (url.host === host && url.pathname !== CALLBACK_PATH) return url.toString();
        } catch {
            // Not an absolute URL; fall through to the root.
        }
    }
    return `${proto}://${host}/`;
}

/** Serialize the edge-token cookie (Secure only on https, so plain-HTTP edges work). */
function buildCookie(name: string, value: string, secure: boolean, maxAge: number): string {
    const attrs = [`${name}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`];
    if (secure) attrs.push("Secure");
    return attrs.join("; ");
}

/**
 * What a visitor may be told about an address-intelligence hit. A manual entry is the
 * operator's own decision and is said to be one; a Tor exit is always a Tor exit; a
 * reputation entry only when Polaris named what the provider found (Tor, a VPN, a
 * datacenter); a timed jail ban is a timed ban, and the rate-limit one says so. A
 * permanent automatic ban - a credential probe - stays generic.
 */
function intelCause(hit: WafIntelEntry): WafBlockCause {
    if (hit.reason === "manual") return "ip_banned";
    if (hit.reason === "tor") return "tor";
    if (hit.cause) return hit.cause;
    if (hit.reason === "ban" && hit.until !== null) return "temporary_ban";
    return "firewall";
}

/** The refusal for a custom rule: its own message when the operator wrote one. */
function ruleBlock(rule: WafCustomRule): GuardDecision {
    const message = rule.message?.trim();
    return message
        ? { status: 403, reason: `rule: ${rule.name}`, cause: "custom", message }
        : { status: 403, reason: `rule: ${rule.name}` };
}

/** Where the edge puts the certificate a visitor's device proved it holds. The edge
 *  clears whatever the visitor sent under this name first. */
const CLIENT_CERT_HEADER = "x-forwarded-tls-client-cert";

/** SHA-256 of the certificate in that header, which holds its base64 without the PEM
 *  lines, URL-escaped, the device's own first. */
function certFingerprint(value: string | undefined): string | null {
    if (!value) return null;
    try {
        const body = (decodeURIComponent(value).split(",")[0] ?? "").replace(
            /-----[A-Z ]+-----|\s/g,
            ""
        );
        return body ? createHash("sha256").update(Buffer.from(body, "base64")).digest("hex") : null;
    } catch {
        return null;
    }
}

/** What the protections say about a request, or null when they let it on. */
function protectionsVerdict(
    protections: WafProtections,
    req: GuardRequest,
    cfg: GuardConfig,
    skipped: ReadonlySet<string>,
    passLasts: number
): GuardDecision | null {
    const facts = requestFacts(req, cfg);
    const { host } = facts;
    const prove = (): GuardDecision | null => {
        if (!host) return { status: 403, reason: "host unknown" };
        const passed = passesChallenge(cfg, req, host, passLasts);
        return passed === true ? null : passed;
    };

    if (!skipped.has("bot_checks")) {
        const kind = protections.crawlers.length > 0 ? crawlerKind(facts.userAgent) : null;
        // A site's robots.txt is how a crawler learns it is not welcome, so it is served.
        if (kind && protections.crawlers.includes(kind) && facts.path !== "/robots.txt") {
            return {
                status: 403,
                reason: `ai crawler: ${kind}`,
                ...(protections.labyrinth ? { maze: true as const } : {})
            };
        }
        const from = protections.hotlink
            ? hotlinkedFrom(
                  { path: facts.path, host, referer: req.referer },
                  protections.hotlinkAllow
              )
            : null;
        if (from) return { status: 403, reason: `hotlink: ${from}` };
        if (protections.botFight && automationSign(facts) !== null) {
            const asked = prove();
            if (asked) return asked;
        }
        if (protections.sessionWatch && cfg.sessions && facts.ip && host && !cfg.passwordGiven) {
            const page = isPageRequest({
                method: facts.method,
                accept: facts.accept,
                destination: req.headerOf?.("sec-fetch-dest")
            });
            const visitor = `${rateSubject(facts.ip)}|${host}|${facts.userAgent?.slice(0, 200) ?? ""}`;
            const since = cfg.sessions.look(visitor, page, cfg.now);
            const asked = since === null || passesChallenge(cfg, req, host, passLasts, since);
            if (asked !== true) return asked;
        }
    }

    // The second look at a request whose password was just accepted counts nothing: it is
    // the same request.
    if (skipped.has("rate_limits") || !cfg.limiter || cfg.passwordGiven !== undefined) return null;
    if (!facts.ip) return null;
    const who = `${rateSubject(facts.ip)}|${(host ?? "").toLowerCase()}`;
    const { loginLimit } = protections;
    if (loginLimit.enabled && isLoginAttempt(facts.method, facts.path, protections.loginPaths)) {
        const until = cfg.limiter.take(`${who}|login`, loginLimit, cfg.now);
        if (until !== null) return overLimit("sign-in attempts", until);
    }
    for (const [index, limit] of protections.rateLimits.entries()) {
        if (!rateLimitCounts(limit, facts.method, facts.path)) continue;
        const until = cfg.limiter.take(`${who}|${index}|${limit.name}`, limit, cfg.now);
        if (until === null) continue;
        if (limit.action === "block") return overLimit(limit.name, until);
        const asked = prove();
        if (asked) return asked;
    }
    return null;
}

/** Too many requests, with when to come back. */
function overLimit(name: string, until: number): GuardDecision {
    return {
        status: 403,
        reason: `rate limit: ${name}`,
        cause: "rate_limited",
        until: until * 1000,
        limited: true
    };
}

/** Decide whether to allow, block, or redirect a forwarded request. */
export function evaluate(req: GuardRequest, cfg: GuardConfig): GuardDecision {
    const proto = req.forwardedProto || "https";
    const host = req.forwardedHost;
    const rule = decodeGuardRule(req.wafHeader);
    const minutes = rule.protections?.challengeMinutes;
    const passLasts = minutes ? minutes * 60 : EDGE_PASS_TTL_SECONDS;

    // Deny first: a denied IP is blocked everywhere, including the login handoff.
    if (rule.deny.length > 0) {
        const ip = clientIp(req.forwardedFor);
        if (!ip) return { status: 403, reason: "client ip unknown" };
        if (ipAllowed(ip, rule.deny)) return { status: 403, reason: "denied ip" };
    }

    // Then the out-of-band list: an address Polaris banned for what it did, a Tor
    // exit, or one a reputation provider flagged. Checked before the custom rules
    // because it is the cheapest test here (one Map lookup) and because a banned
    // address should not be able to talk its way past with a well-chosen header.
    if (cfg.intel && cfg.intel.size > 0) {
        const hit = cfg.intel.match(clientIp(req.forwardedFor), cfg.now * 1000);
        // A reputation verdict alone never closes the dashboard's way in: on a shared
        // address it describes other people, and the person on it has to be able to
        // sign in - which is what lifts the ban. Everything else on the route stays
        // blocked, and every other kind of entry blocks everything.
        const spared =
            hit !== null &&
            rule.dashboard === true &&
            reputationSparesPath(hit, parseUri(req.forwardedUri, proto, host)?.pathname ?? null);
        if (hit && !spared && hit.challenge === true && host) {
            // A verdict the evidence cannot tell from a person: the browser check, which
            // a browser passes by itself and a script does not, instead of a refusal.
            const passed = passesChallenge(cfg, req, host, passLasts);
            if (passed !== true) return passed;
        } else if (hit && !spared) {
            const liftable = signInLiftsBan(hit);
            return {
                status: 403,
                reason: `intel: ${hit.reason}${hit.note ? ` (${hit.note})` : ""}`,
                cause: intelCause(hit),
                until: hit.until,
                ...(liftable
                    ? {
                          release: {
                              until: hit.until,
                              // On the dashboard the sign-in is its own page; elsewhere
                              // only where the route names its Polaris, because the
                              // environment's fallback may be a LAN name.
                              signIn:
                                  rule.dashboard === true
                                      ? SIGN_IN_PAGE
                                      : rule.loginUrl
                                        ? `${rule.loginUrl}${SIGN_IN_PAGE}`
                                        : null
                          }
                      }
                    : {})
            };
        }
    }

    // Off the air on purpose. Ahead of the operator's own rules, because one that
    // admits a request admits it past the firewall, not into a service somebody is
    // working on: who still gets in is the maintenance's own list.
    if (heldByMaintenance(rule.maintenance, clientIp(req.forwardedFor), cfg.now))
        return { status: 503, maintenance: rule.maintenance };

    // Custom rules next, before the login handoff: a rule that admits a request is
    // meant to admit it, and one that blocks it should not first be sent round a
    // login it was never going to be allowed past.
    //
    // A `skip` rule decides nothing and instead names what the request no longer has
    // to pass, so the checks below ask whether they were skipped rather than whether a
    // rule matched. The managed packs are expanded into this same list, which is why
    // skipping them is a filter on the walk rather than a separate stage: a pack rule
    // is an ordinary rule that happens to have been written by us.
    let skipped: ReadonlySet<string> = EMPTY_SKIP;
    const managed = rule.managedRules ?? [];
    if (rule.rules.length > 0 || managed.length > 0) {
        const facts = requestFacts(req, cfg, rule.endpointScopes);

        const own = evaluateWafRules(
            rule.rules,
            facts,
            () => host !== undefined && passesChallenge(cfg, req, host, passLasts) === true
        );
        skipped = own.skipped;
        if (own.verdict?.action === "block") return ruleBlock(own.verdict.rule);
        if (own.verdict?.action === "allow") return { status: 200 };
        if (own.verdict?.action === "challenge") {
            if (!host) return { status: 403, reason: "host unknown" };
            const passed = passesChallenge(cfg, req, host, passLasts);
            if (passed !== true) return passed;
        }

        // The packs, unless a rule above stepped over them. They are only ever `block`
        // rules, so their outcome cannot skip anything further. They look for other
        // software's paths, so they never judge a picture or a font, nor - on the
        // dashboard - a route Polaris serves itself (`waf-own-paths.ts`): its own
        // Marketplace shows a phpMyAdmin logo, and that is not a scan.
        const ownPath =
            isStaticAssetPath(facts.path) ||
            (rule.dashboard === true && isPolarisOwnPath(facts.path));
        if (!skipped.has("managed_rules") && managed.length > 0 && !ownPath) {
            const verdict = evaluateWafRules(managed, facts).verdict;
            if (verdict?.action === "block")
                return { status: 403, reason: `rule: ${verdict.rule.name}` };
            if (verdict?.action === "allow") return { status: 200 };
        }
    }

    // After the custom rules too, and before the integrity check because it is the more
    // precise of the two: when a request would fail both, "sql union select in the
    // query" tells an operator what happened and "no user agent" does not.
    //
    // The URI is split rather than parsed. `new URL` would allocate and re-encode on a
    // check that runs for every request on every route, and the raw request line is
    // what should be scanned anyway - the signatures are matched against the bytes the
    // client actually sent, after this check's own decoding.
    if (
        !skipped.has("injection_checks") &&
        (rule.sqlInjectionProtection === true || rule.xssProtection === true)
    ) {
        const uri = req.forwardedUri ?? "";
        const split = uri.indexOf("?");
        const failure = injectionFailure(
            {
                path: split < 0 ? uri : uri.slice(0, split),
                query: split < 0 ? null : uri.slice(split + 1),
                userAgent: req.userAgent
            },
            { sql: rule.sqlInjectionProtection === true, xss: rule.xssProtection === true }
        );
        if (failure) return { status: 403, reason: `injection: ${failure}` };
    }

    // After the custom rules, deliberately. This is a heuristic and every heuristic is
    // wrong about something; putting it here means an operator who finds the thing it
    // is wrong about writes an `allow` above it, which is the same exception mechanism
    // every other block on this path already has.
    if (!skipped.has("browser_integrity") && rule.browserIntegrity === true) {
        const failure = browserIntegrityFailure({
            userAgent: req.userAgent,
            accept: req.accept,
            acceptLanguage: req.acceptLanguage,
            acceptEncoding: req.acceptEncoding
        });
        if (failure) return { status: 403, reason: `browser integrity: ${failure}` };
    }

    // Who may crawl, which clients are asked for proof, whose pages show the images, and
    // how often one address may ask. After the rules, so an allow or a skip above is the
    // exception to these like it is to everything else.
    if (rule.protections) {
        const held = protectionsVerdict(rule.protections, req, cfg, skipped, passLasts);
        if (held) return held;
    }

    // A device with one of the service's certificates, and nobody else. Unlike the
    // address list, not knowing the certificate refuses: this one grants.
    if (rule.clientCert) {
        const held = certFingerprint(req.headerOf?.(CLIENT_CERT_HEADER));
        const scope = held ? (cfg.intel?.certScope(held) ?? null) : null;
        if (scope === null || !rule.clientCert.includes(scope))
            return { status: 403, reason: "client certificate", cause: "certificate" };
    }

    // The challenge comes after every refusal - a request the rules block is blocked,
    // not asked to solve something first - and before the login, so a flood of
    // anonymous requests never reaches the login handoff at all. A rule can step over
    // it for a path only machines call, like a webhook, which a browser check would
    // otherwise shut out entirely.
    if (!skipped.has("challenge") && rule.challenge === true) {
        if (!host) return { status: 403, reason: "host unknown" };
        const passed = passesChallenge(cfg, req, host, passLasts);
        if (passed !== true) return passed;
    }

    // The password next, ahead of the login: both are asked for where both are set.
    if (rule.password && cfg.passwordGiven !== rule.password.hash) {
        if (!host) return { status: 403, reason: "host unknown" };
        const held = verifyEdgePassword(
            readCookie(req.cookie, EDGE_PASSWORD_COOKIE),
            { hash: rule.password.hash, host, now: cfg.now },
            cfg.challengeSecret || cfg.secret
        );
        if (!held && !passwordLeavesOpen(rule.password.open, req.forwardedUri)) {
            const link = takePasswordLink(req.forwardedUri);
            const until =
                link && verifyPasswordLink(link.proof, { hash: rule.password.hash, host, now: cfg.now });
            if (!link || !until) return { status: 401, password: rule.password };
            return {
                status: 302,
                // The whole address: a path alone could be read as another host's.
                location: `${proto}://${host}${link.rest}`,
                setCookie: passwordCookie(cfg, req, rule.password, until - cfg.now)
            };
        }
    }

    if (rule.requireLogin) {
        // Without a host we can neither bind/verify the token's audience nor build a
        // redirect, so fail closed rather than admit the request.
        if (!host) return { status: 403, reason: "host unknown" };
        const uri = parseUri(req.forwardedUri, proto, host);
        const trust = { secret: cfg.secret, keys: rule.keys };
        const listed = (decision: GuardDecision): GuardDecision =>
            decision.status === 200 ? (unlisted(rule, req, cfg) ?? decision) : decision;
        // Login handoff back from Polaris: mint the URL token into a same-domain cookie.
        // A route that carries public keys reads the Ed25519 token; Polaris sends the
        // HMAC one beside it for guards that predate them.
        if (uri && uri.pathname === CALLBACK_PATH) {
            const token =
                uri.searchParams.get((rule.keys?.length ?? 0) > 0 ? "etoken" : "token") ?? "";
            const verified = verifyEdgeTokenFor(token, trust, cfg.now, host);
            if (verified && !loginTooOld(verified, rule, cfg.now)) {
                // Kept past its expiry for when Polaris cannot be reached; until then an
                // expired one is sent for another like always.
                const until = Math.max(verified.exp, verified.away ?? 0);
                const maxAge = Math.max(1, until - cfg.now);
                return {
                    status: 302,
                    location: sameHostRedirect(uri.searchParams.get("redirect"), proto, host),
                    setCookie: buildCookie(cfg.cookieName, token, proto === "https", maxAge)
                };
            }
            // Round the login again, back to where the visitor was headed - not to this
            // URL, whose token is the thing that just failed.
            const headedFor = sameHostRedirect(uri.searchParams.get("redirect"), proto, host);
            const asked = signIn(cfg, req, proto, rule, headedFor);
            return asked.status === 200 ? { status: 302, location: headedFor } : asked;
        }
        const token = readCookie(req.cookie, cfg.cookieName);
        // Past its expiry only while Polaris is known to be gone, and only on a guard that
        // holds the list of accounts Polaris shut out before it went.
        const away = (cfg.intel?.at ?? 0) > 0 && signInDown(cfg, rule);
        const verified = verifyEdgeTokenFor(token, trust, cfg.now, host, away);
        if (!verified) return listed(signIn(cfg, req, proto, rule));
        // Older than this route takes, however long the token itself has left: a
        // private address re-decides who gets in every few minutes, and a token minted
        // before the address turned private never went through that decision at all.
        if (loginTooOld(verified, rule, cfg.now)) return listed(signIn(cfg, req, proto, rule));
        // Polaris re-decided this account after the token was minted - its membership
        // moved, it was banned, or its sessions were revoked. Asked here rather than
        // inside the principal check below, because "this account may no longer come in
        // at all" is not a question about the rule: before this, revoking somebody's
        // sessions left them still served by every route they already held a token for.
        // Sending them back cannot loop - a token minted now is not superseded by a
        // change that predates it.
        // With Polaris down that is a refusal rather than a redirect: the account was
        // re-decided, and nothing can re-decide it in its favour until Polaris is back.
        if (principalsSuperseded(verified, cfg.intel?.movedAt(verified.sub) ?? null)) {
            return listed(signIn(cfg, req, proto, rule));
        }
        return listed(admits(verified, rule, cfg, req, proto));
    }
    return unlisted(rule, req, cfg) ?? { status: 200 };
}

/**
 * Decide a signed-in visitor against the principals the rule names.
 *
 * Three outcomes rather than two. A token that cannot answer the question is sent back
 * for one that can: either it predates membership entirely (no `prn` - it proves who
 * the holder is and nothing about what they belong to), or its membership claim has
 * been overtaken, which is how a group or role change reaches a service that is already
 * running. Neither can loop, because what the visitor comes back with is precisely what
 * was missing. A token that *can* answer is final: it is refused outright rather than
 * sent back, because Polaris has already made this same decision from the live rule and
 * sending it there again could only loop.
 *
 * Both the verdict and the staleness are taken against the guard's own clock, so a
 * grant that starts or lapses does so on time rather than whenever the holder's token
 * happens to expire.
 */
function admits(
    token: { readonly sub: string; readonly iat?: number; readonly prn?: readonly string[] },
    rule: GuardRule,
    cfg: GuardConfig,
    req: GuardRequest,
    proto: string
): GuardDecision {
    const named = (rule.loginAllowLists?.length ?? 0) > 0 || (rule.loginDeny?.length ?? 0) > 0;
    if (!named) return { status: 200 };
    if (!token.prn) return signIn(cfg, req, proto, rule);
    // The backstop, and only here: a route that names nobody keeps its token for its
    // full life, while one that decides by membership refuses to act on a claim old
    // enough that a change could have been missed on an edge no snapshot reaches.
    //
    // Except while Polaris is down. The backstop exists to send the visitor for a
    // fresher claim, and there is nowhere to get one: the claim is acted on until the
    // token's hard expiry instead, with the snapshot on disk still refusing anybody
    // Polaris re-decided before it went away.
    if (membershipTooOld(token, cfg.now) && !signInDown(cfg, rule)) {
        return { status: 302, location: loginRedirect(cfg, req, proto, rule) };
    }
    // `user:<sub>` is proven by the signature over `sub` itself, so it holds even for a
    // token minted while the account belonged to nothing.
    const held = new Set([`user:${token.sub}`, ...token.prn]);
    const verdict = principalVerdict(rule, held, cfg.now);
    if (verdict === "admitted") return { status: 200 };
    // The account is the cause, and another account on the same browser may be let in:
    // the page links Polaris's own switch page, which holds the browser's sessions, and
    // comes back here through the sign-in hop with whichever one is chosen. A link and
    // nothing else, so a visitor who is admitted pays nothing for it.
    const returnTo = originalUrl(req, proto);
    const base = loginBase(cfg, rule);
    return {
        status: 403,
        reason: verdict === "refused" ? "refused by this scope" : "not admitted by this scope",
        cause: verdict === "refused" ? "account_refused" : "account_not_admitted",
        ...(returnTo && base && !signInDown(cfg, rule)
            ? { switchAccount: `${base}/oauth/switch?redirect=${encodeURIComponent(returnTo)}` }
            : {})
    };
}
