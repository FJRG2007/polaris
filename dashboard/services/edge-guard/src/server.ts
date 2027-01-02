/**
 * HTTP wrapper for the edge guard. A thin marshaller: it turns Traefik's forwarded
 * request headers into a GuardRequest, calls the pure `evaluate`, and writes the
 * status back - with the block page as the body of a 403, which is what the visitor
 * ends up reading. `/health` is a liveness probe; every other path is treated as the
 * forwardAuth check, so Traefik can point at `/authz` (or any path) uniformly.
 */

import { downPageWords, PAGE_SCRIPTS_PATH, VACANT_PATH } from "@polaris/core";
import { sendVacant } from "./vacant.js";
import { sendRedirect } from "./redirect.js";
import { pageLoads } from "./page-reports.js";
import { blockLog, sendBlocked } from "./block-page.js";
import { sendSignInUnavailable } from "./signin-unavailable.js";
import { sendChallenge } from "./challenge-page.js";
import { sendMaintenance } from "./maintenance-page.js";
import { sendPassword, settlePassword } from "./password-gate.js";
import { PASSWORD_ATTEMPT_HEADER } from "@polaris/core";
import { clientIp, evaluate, type GuardConfig, type GuardDecision } from "./authz.js";
import {
    TAILNET_COOKIES_PATH,
    WAF_BLOCK_LOOKUP_PATH,
    isWafBlockReference,
    tailnetAppCookies,
    wafBlockLookupAllowed
} from "@polaris/core/waf";
import { createServer, type IncomingMessage, type Server } from "node:http";

/** The header `/health` names this guard's optional abilities in, comma-separated. */
export const GUARD_FEATURES_HEADER = "x-polaris-guard-features";

/** What this guard enforces beyond the rules every guard has always read. `frame` is
 *  the proxy merging framing protection into the app's own response headers. */
export const GUARD_FEATURES = "challenge,frame,ed25519,blocks,vacant,maintenance,password,reserve,protections,places,scripts";

/** First value of a request header (Node lower-cases header names). */
function header(req: IncomingMessage, name: string): string | undefined {
    const value = req.headers[name];
    return Array.isArray(value) ? value[0] : value;
}

/** Build the guard's HTTP server. `config` is called per request so `now` (and any
 *  env re-read) is fresh on every check. */
export function createGuardServer(config: () => GuardConfig): Server {
    return createServer((req, res) => {
        const url = req.url ?? "/";
        if (url === "/health" || url.startsWith("/health?")) {
            // What this guard can do, for a dashboard that has to know whether a
            // setting it writes will actually be enforced here: a guard too old to
            // challenge would read the flag and ignore it without a word.
            res.writeHead(200, {
                "content-type": "text/plain",
                [GUARD_FEATURES_HEADER]: GUARD_FEATURES
            });
            res.end("ok");
            return;
        }
        // The page an app's error middleware shows when its upstream is down, and the
        // one the catch-all router serves for an unclaimed name. Served here as well as
        // on the proxy listener because this listener never carries a visitor's own
        // path: Traefik only ever calls it at the forwardAuth address. On the proxy,
        // the error page's sub-request arrives with the signed origin header the
        // route's later middlewares stamped onto the shared request, so the proxy
        // took it for app traffic and dialled the stopped app a second time - which
        // is how a stopped service still answered `Bad gateway`.
        if (
            url === VACANT_PATH ||
            url.startsWith(`${VACANT_PATH}/`) ||
            url.startsWith(`${VACANT_PATH}?`)
        ) {
            sendVacant(res, {
                host: header(req, "x-forwarded-host") ?? header(req, "host"),
                accept: header(req, "accept"),
                path: url,
                // Only here: no visitor's own path ever reaches this listener, so
                // nobody can write words of theirs on somebody else's domain.
                words: downPageWords(url)
            });
            return;
        }
        if (url.startsWith(WAF_BLOCK_LOOKUP_PATH)) {
            // The Firewall screen asking what one block was. Never reached by a
            // visitor - Traefik calls this server at its forwardAuth address only -
            // but a deployed app shares the network, so it answers only to Polaris.
            const reference = url.slice(WAF_BLOCK_LOOKUP_PATH.length).toLowerCase();
            const json = { "content-type": "application/json", "cache-control": "no-store" };
            if (!wafBlockLookupAllowed(header(req, "authorization"), config().secret)) {
                res.writeHead(401, json);
                res.end('{"error":"unauthorized"}');
                return;
            }
            const found = isWafBlockReference(reference) ? blockLog.find(reference) : null;
            res.writeHead(found ? 200 : 404, json);
            res.end(found ? JSON.stringify(found) : `{"error":"unknown","held":${blockLog.size}}`);
            return;
        }
        if (url === PAGE_SCRIPTS_PATH) {
            const json = { "content-type": "application/json", "cache-control": "no-store" };
            const allowed = wafBlockLookupAllowed(header(req, "authorization"), config().secret);
            res.writeHead(allowed ? 200 : 401, json);
            res.end(allowed ? JSON.stringify(pageLoads.list()) : '{"error":"unauthorized"}');
            return;
        }
        if (url === TAILNET_COOKIES_PATH) {
            // Read back by Traefik as the request's Cookie header, so an answer
            // without one strips them all.
            const cookie = tailnetAppCookies(header(req, "cookie"));
            res.writeHead(200, cookie ? { cookie } : {});
            res.end();
            return;
        }
        const cfg = config();
        const guardRequest = {
            wafHeader: header(req, "x-polaris-waf"),
            forwardedFor: header(req, "x-forwarded-for"),
            forwardedProto: header(req, "x-forwarded-proto"),
            forwardedHost: header(req, "x-forwarded-host"),
            forwardedUri: header(req, "x-forwarded-uri"),
            // Traefik forwards the original method as a header; the guard's own
            // request is always a GET, so `req.method` would say nothing.
            forwardedMethod: header(req, "x-forwarded-method"),
            userAgent: header(req, "user-agent"),
            // forwardAuth copies the original request's headers onto the guard's
            // check, so these are the visitor's own rather than Traefik's.
            accept: header(req, "accept"),
            acceptLanguage: header(req, "accept-language"),
            acceptEncoding: header(req, "accept-encoding"),
            cookie: header(req, "cookie"),
            referer: header(req, "referer"),
            headerOf: (name: string) => header(req, name)
        };
        const answer = (decision: Exclude<GuardDecision, { status: 401 }>): void => {
            if (decision.status === 302) {
                sendRedirect(res, decision.location, decision.setCookie);
                return;
            }
            if (decision.status === 503) {
                if ("signInUnavailable" in decision) {
                    sendSignInUnavailable(res, {
                        host: header(req, "x-forwarded-host"),
                        accept: header(req, "accept")
                    });
                    return;
                }
                if ("maintenance" in decision) {
                    sendMaintenance(res, {
                        maintenance: decision.maintenance,
                        host: header(req, "x-forwarded-host"),
                        accept: header(req, "accept"),
                        acceptLanguage: header(req, "accept-language"),
                        now: Math.floor(Date.now() / 1000)
                    });
                    return;
                }
                sendChallenge(res, {
                    challenge: decision.challenge,
                    bits: decision.bits,
                    lasts: decision.lasts,
                    host: header(req, "x-forwarded-host"),
                    ip: clientIp(header(req, "x-forwarded-for")),
                    accept: header(req, "accept"),
                    secure: (header(req, "x-forwarded-proto") ?? "https") === "https"
                });
                return;
            }
            if (decision.status === 403) {
                // Traefik serves a non-2xx forwardAuth response to the client as it stands,
                // body included, so the block page is written here rather than by whatever
                // the request was headed for - which never sees the request at all.
                sendBlocked(res, {
                    host: header(req, "x-forwarded-host"),
                    ip: clientIp(header(req, "x-forwarded-for")),
                    accept: header(req, "accept"),
                    reason: decision.reason,
                    uri: header(req, "x-forwarded-uri"),
                    method: header(req, "x-forwarded-method"),
                    userAgent: header(req, "user-agent"),
                    release: decision.release,
                    acceptLanguage: header(req, "accept-language"),
                    cause: decision.cause,
                    message: decision.message,
                    until: decision.until,
                    switchAccount: decision.switchAccount,
                    limited: decision.limited
                });
                return;
            }
            res.writeHead(200);
            res.end();
        };
        const decision = evaluate(guardRequest, cfg);
        if (decision.status !== 401) return answer(decision);
        const reserve = decision.reserve === true;
        const attempt = {
            authorization: header(req, "authorization"),
            fromPage: header(req, PASSWORD_ATTEMPT_HEADER) !== undefined
        };
        void settlePassword(guardRequest, cfg, decision.password, attempt, reserve)
            .then((outcome) => {
                if (outcome.kind === "decision") return answer(outcome.decision);
                sendPassword(res, outcome, {
                    host: guardRequest.forwardedHost,
                    accept: guardRequest.accept,
                    acceptLanguage: guardRequest.acceptLanguage,
                    reserve
                });
            })
            .catch(() => {
                if (!res.headersSent) res.writeHead(500);
                res.end();
            });
    });
}
