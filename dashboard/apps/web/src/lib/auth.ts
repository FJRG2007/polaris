/**
 * The app's better-auth instance. Constructed once here (env is guaranteed in a
 * running server) from the shared factory, and re-exported so route handlers,
 * server actions, and the session helpers all share one configuration. Requests
 * to the auth endpoints go through handleAuthRequest instead, which differs only
 * in which address a passkey is bound to.
 *
 * The hostnames this deployment answers on are resolved per request from the domain
 * configuration - the same list published to the edge - so signing in on a domain
 * configured after install works immediately, instead of being refused as an
 * untrusted origin until someone restarts the container. The domain modules are
 * imported lazily inside the resolver: they reach the database, and this module is
 * loaded by everything.
 */

import { createRequestAuth } from "@polaris/auth";
import { androidAppOrigins } from "./mobile/asset-links";
import { checkFloorMs } from "./chat/e2ee/clear-password-pool";

const requestAuth = createRequestAuth({
    appOrigins: () => androidAppOrigins(),
    // An account whose password was set over OPAQUE has a hash that opens for
    // nothing; a password an old client or a remaining form posts is checked
    // against its record instead. Imported lazily: it reaches the database.
    passwordFallback: async ({ hash, password }) =>
        (await import("./chat/e2ee/opaque-service")).passwordOpensHashlessAccount(hash, password),
    // A wrong password takes as long whether or not the fallback had a record
    // to try. Read from the pool directly: it never touches the database.
    passwordCheckFloorMs: () => checkFloorMs(),
    configuredHosts: async (request) => {
        const [
            { dashboardHosts, publicHostname },
            { getPolarisPublicUrl },
            { getTailscaleHost },
            { lanSignInHosts },
            { publicIpSignInHosts }
        ] = await Promise.all([
            import("./domain-edge"),
            import("./polaris-tunnel-service"),
            import("./tailscale/tailscale-service"),
            import("./lan-sign-in"),
            import("./public-ip-access")
        ]);
        const [hosts, tunnel, tailnet, lan, publicIp] = await Promise.all([
            dashboardHosts(),
            // A tunnel publishes the dashboard on a hostname nobody configured - the
            // provider mints it - so it is collected separately from the domains.
            getPolarisPublicUrl().catch(() => null),
            // Tailscale names the machine the same way, under the tailnet's ts.net.
            getTailscaleHost().catch(() => null),
            // The machine's own private addresses, unless an administrator
            // turned that off (Admin > Domains, `polaris lan-access`).
            lanSignInHosts(request).catch(() => []),
            // The server's public address, for a browser the setup link let in
            // (lib/public-ip-access-token) - before a domain, or kept beside one.
            publicIpSignInHosts(request).catch(() => [])
        ]);
        const tunnelHost = publicHostname(tunnel);
        return [
            ...hosts,
            ...(tunnelHost ? [tunnelHost] : []),
            ...(tailnet ? [tailnet] : []),
            ...lan,
            ...publicIp
        ];
    },
    // The sign-in check (docs/auth-captcha.md): refused before better-auth sees
    // the request when an unauthenticated credential endpoint carries no valid
    // proof. Lazily imported: it reaches the database.
    credentialGuard: async (request, run) =>
        (await import("./captcha/guard")).guardCredentialRequest(request, run),
    // Lazily imported for the same reason as the domain modules: the mail service
    // reaches the database and pulls in an SMTP client, and this module is loaded
    // by everything. Resolved per send, so nominating a channel takes effect
    // without a restart.
    sendMail: async (message) => {
        const { sendAuthEmail } = await import("./auth-mail");
        return sendAuthEmail(message, { kind: "sign-in" });
    },
    // Same reason, and the same per-send resolution: which methods an account
    // accepts, and whether any of them can deliver, is decided at the moment a
    // code is asked for rather than fixed when the server started.
    sendTwoFactorCode: async (input) => {
        const { sendTwoFactorCode } = await import("./two-factor-delivery");
        return sendTwoFactorCode(input);
    },
    gateTwoFactorSend: async (input) => {
        const { gateTwoFactorSend } = await import("./two-factor-delivery");
        return gateTwoFactorSend(input);
    },
    // A sign-in is the evidence a reputation provider's verdict lacked: somebody with
    // an account is on that address. Lazily imported like the rest - the firewall
    // service reaches the database and the edge snapshot.
    onSessionCreated: async (session) => {
        const { liftBanOnSignIn } = await import("./waf-intel-service");
        await liftBanOnSignIn(session.ipAddress, session.userId);
        // Files shared with an address this account has proved it owns become
        // shares now. Never a reason to fail a sign-in.
        try {
            const { claimDriveInvites } = await import("./drive-invites");
            await claimDriveInvites(session.userId);
        } catch (caught) {
            console.error("polaris: drive invitations could not be claimed on sign-in:", caught);
        }
    }
});

export const auth = requestAuth.auth;

/**
 * The catch-all route's handler. It serves each request with the passkey relying
 * party of the address it arrived on, so a passkey can be added and used on any
 * of the names this deployment answers on rather than only the published one.
 */
export const handleAuthRequest = requestAuth.handle;

/** The relying party and origins a passkey step-up on this request's address is
 *  checked against, or null where no passkey can work (`lib/passkey-step-up`). */
export const passkeyCeremony = requestAuth.passkeyCeremony;

/** Which relying party a passkey ceremony on this request's address runs under,
 *  and whether the main host's passkeys can work here at all. */
export const passkeyHere = requestAuth.passkeyHere;

/** The main host and the origins its `/.well-known/webauthn` lists, from the
 *  live host list - a domain added or removed shows on the next call. */
export const relatedOrigins = requestAuth.relatedOrigins;
