/**
 * What the account's rules would do to the session making this request - the
 * check every change on the access screen runs before it is written, so nobody
 * locks themselves out without seeing it coming.
 *
 * A plain server module rather than part of the actions file: everything a
 * "use server" file exports is callable from a browser, and this takes a user id.
 */

import { evaluateAccountRules, type AccountRule } from "@polaris/core";
import { resolveAccountRuleFacts, type GroupChange } from "@/lib/account-rules";
import { onOwnVpn } from "@/lib/vpn/own-exit";
import { clientIp, clientUserAgent, clientUserAgentBrands, clientUserAgentPlatform } from "@/lib/request-context";

export interface RulePreview {
    action: AccountRule["action"];
    ruleName: string | null;
    ip: string | null;
    country: string | null;
    browser: string | null;
    os: string | null;
    /** The rules that would stand aside because this server sees the address as
     *  a VPN exit, by name. */
    vpnExcused: string[];
    /** The rules that would stand aside because the session is on the account's
     *  own Polaris VPN, by name. */
    ownVpnExcused: string[];
}

export async function judgeCurrentSession(
    userId: string,
    rules: readonly AccountRule[],
    groupChange?: GroupChange,
    /** The session making the request, so the phone app's proof on it counts. */
    sessionId?: string
): Promise<RulePreview> {
    const [ip, userAgent, brands, platform] = await Promise.all([
        clientIp(),
        clientUserAgent(),
        clientUserAgentBrands(),
        clientUserAgentPlatform()
    ]);
    const facts = await resolveAccountRuleFacts(
        userId,
        rules,
        ip ?? null,
        { userAgent: userAgent ?? null, brands: brands ?? null, platform: platform ?? null },
        undefined,
        groupChange,
        sessionId ? { sessionId } : "request"
    );
    // Judged as the session guard judges it, so a session on the account's own
    // VPN is not told a save would lock it out when the guard would let it be.
    const verdict = evaluateAccountRules(rules, { ...facts, ownVpn: await onOwnVpn(userId, ip ?? null) });
    return {
        action: verdict.action,
        ruleName: verdict.rule?.name ?? null,
        ip: facts.ip,
        country: facts.country,
        browser: facts.browser,
        os: facts.os,
        vpnExcused: verdict.vpnExcused.map((rule) => rule.name),
        ownVpnExcused: verdict.ownVpnExcused.map((rule) => rule.name)
    };
}
