/**
 * Edge login authorize endpoint. The co-located edge guard redirects an
 * unauthenticated visitor of a require-login app here; Polaris authenticates them
 * with its normal session, mints a short-lived, host-bound signed edge token, and
 * bounces back to the app's `/edge/callback`, where the guard converts the token
 * into a same-domain cookie. Polaris cannot set a cookie on the app's domain
 * directly (cross-origin), which is why the token travels in the URL for one hop;
 * it is bound to the app host (`aud`) so it is useless anywhere else. Node runtime
 * so it can read the session and sign with the auth secret.
 *
 * Being signed in is not always enough: the service's firewall rule can name which
 * users, groups or roles the login admits and which it refuses, each only within a
 * window if the operator set one. That is checked here, against the live rule, and the
 * principals the account resolved to travel in the token so the guard can keep checking
 * it offline afterwards.
 */

import { randomUUID } from "node:crypto";
import { loadEnv } from "@polaris/config";
import { resolveSession } from "@/lib/session";
import { guardSession } from "@/lib/session-guard";
import { wafBlockLocale, wafBlockPage } from "@polaris/core";
import { resolveWaf } from "@/lib/waf-service";
import { clientIp } from "@/lib/request-context";
import { principalsOfUser } from "@polaris/auth";
import { projectAccess } from "@/lib/deploy-project-access";
import { PRIVATE_TOKEN_TTL_SECONDS, privateHostVerdict } from "@/lib/deploy/private-domain";
import { privateDomainsForHost } from "@/lib/deploy-service";
import { edgeSigningKey } from "@/lib/edge-signing-key";
import { edgeAuthorizePath, edgeSwitchPath, routedEdgeTarget } from "@/lib/edge-switch";
import { mayOpenShare, routedShareTarget } from "@/lib/deploy/wireguard/share-service";
import {
    EDGE_TOKEN_AWAY_SECONDS,
    EDGE_TOKEN_TTL_SECONDS,
    principalVerdict,
    signEdgeToken,
    signEdgeTokenEd25519
} from "@polaris/core/waf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Never stored: a tab reopened the next day loads preferring the browser's cache,
 *  and a stored hop here replays a token that expired overnight - the edge guard
 *  sends it straight back, and the two bounce until the browser gives up. */
function redirect(location: string): Response {
    return new Response(null, { status: 302, headers: { location, "cache-control": "no-store" } });
}

export async function GET(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const target = url.searchParams.get("redirect");
    // The target must be an absolute http(s) URL for a host this instance actually
    // routes; reject anything else so this endpoint can never be turned into an open
    // redirector or a token oracle that leaks a signed token to an arbitrary site.
    // An org-only port share is the other kind of address the guard sends here: it
    // has no service behind it, only the organization whose members may open it.
    const routed =
        (await routedEdgeTarget(target)) ?? (await routedShareTarget(target));
    if (!routed) return new Response("Invalid redirect", { status: 400 });
    const { url: appOrigin } = routed;

    const session = await resolveSession();
    if (!session) {
        // Not signed in: send to the Polaris login, preserving the return trip. A
        // relative Location resolves against the public URL (request.url is the
        // internal upstream behind the reverse proxy).
        const back = edgeAuthorizePath(target as string);
        return redirect(`/oauth/login?redirect=${encodeURIComponent(back)}`);
    }

    // Signed in is not the same as cleared. A sign-in still waiting for approval,
    // a locked screen, a refused address or a second factor the instance demands
    // all stop a page, and a token minted here is a page on another host: it gets
    // the same verdict, and is sent where the dashboard would send it.
    const cleared = await guardSession({
        userId: session.id,
        sessionId: session.sessionId,
        sessionCreatedAt: session.sessionCreatedAt
    });
    if (!cleared.ok) return redirect(cleared.redirect);

    const userId = session.id;
    const now = Math.floor(Date.now() / 1000);
    const share = "share" in routed ? routed.share : null;
    const [waf, principals, privateRules] = await Promise.all([
        "applicationId" in routed ? resolveWaf(routed.applicationId) : null,
        principalsOfUser(userId),
        share ? [] : privateDomainsForHost(appOrigin.host)
    ]);
    const held = new Set(principals.map((entry) => `${entry.principalType}:${entry.principalId}`));
    // Signed in, but this service's firewall names who may reach it and this account is
    // not one of them - or is one of the accounts it refuses. Answered here rather than
    // left to the guard: the guard is where a visitor ends up after this hop, so minting
    // a token it will reject is how a redirect loop starts. It is also the only place
    // that can say why - the guard sees a rule and a token, never an account.
    const firewallVerdict = share
        ? (await mayOpenShare(share, userId))
            ? "admitted"
            : "not-admitted"
        : principalVerdict(
              { loginAllowLists: waf!.loginAllowLists, loginDeny: waf!.loginDeny },
              held,
              now
          );
    // A private address answers the project's members, the people it names, or both -
    // and membership is only knowable here, live, never at the edge. Asked only when
    // the firewall has not already refused, so a blocked account costs no lookup.
    const isPrivate = privateRules.length > 0;
    // A share's membership was decided just now, like a private address's.
    const shortLived = isPrivate || share !== null;
    const verdict =
        firewallVerdict === "admitted" && isPrivate
            ? await privateHostVerdict(
                  privateRules,
                  held,
                  async (projectId) => (await projectAccess(projectId, userId)) !== null,
                  now
              )
            : firewallVerdict;
    if (verdict !== "admitted") {
        // The same page the guard serves, because it is the same visitor and the same
        // refusal - only this one can say what it was about, since the account is signed
        // in and already knows who it is. It is also the only one that can offer the other
        // accounts on this browser: a link to this same host, which holds their sessions,
        // and nothing the page loads or runs - an admitted visitor never sees it.
        const { locale, dir } = wafBlockLocale(request.headers.get("accept-language"));
        const page = wafBlockPage({
            reference: randomUUID(),
            host: appOrigin.host,
            ip: await clientIp(),
            cause: verdict === "refused" ? "account_refused" : "account_not_admitted",
            switchAccount: edgeSwitchPath(target as string),
            locale,
            dir
        });
        return new Response(page, {
            status: 403,
            headers: {
                "content-type": "text/html; charset=utf-8",
                "content-language": locale,
                "cache-control": "no-store"
            }
        });
    }

    const secret = loadEnv().POLARIS_AUTH_SECRET;
    const claims = {
        sub: userId,
        aud: appOrigin.host,
        // The hard expiry, and how much longer it lets its holder in while Polaris cannot
        // be reached to renew it.
        // A private address keeps it to minutes: membership was decided just now and
        // is not re-decided at the edge, so this is how long a removal takes to land.
        exp: now + (shortLived ? PRIVATE_TOKEN_TTL_SECONDS : EDGE_TOKEN_TTL_SECONDS),
        ...(shortLived ? {} : { away: now + EDGE_TOKEN_AWAY_SECONDS }),
        // When these principals were true. What lets the guard tell a token that
        // predates a membership change from one that reflects it.
        iat: now,
        // Carried so the guard can answer the same question offline on every later
        // request, without Polaris and without a membership lookup at the edge.
        prn: [...held]
    };
    const callback = new URL("/edge/callback", appOrigin);
    // Two signatures over the same claims. A guard whose route carries Polaris's
    // public key reads `etoken` and verifies it with that key alone; one older than
    // that reads `token`, signed with the secret it was deployed with.
    callback.searchParams.set("token", signEdgeToken(claims, secret));
    const signing = await edgeSigningKey().catch((error: unknown) => {
        console.error(
            "polaris: the edge signing key could not be read:",
            error instanceof Error ? error.message : error
        );
        return null;
    });
    if (signing)
        callback.searchParams.set("etoken", signEdgeTokenEd25519(claims, signing.privateKey));
    callback.searchParams.set("redirect", target as string);
    return redirect(callback.toString());
}
