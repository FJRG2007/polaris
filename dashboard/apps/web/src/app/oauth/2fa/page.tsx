/**
 * The second-factor challenge, reached when sign-in returns twoFactorRedirect.
 * better-auth holds a short-lived challenge cookie at this point and no session
 * exists yet, so the verification itself runs through its browser client - the
 * one that owns that cookie.
 *
 * What the screen may offer is resolved here instead, from that same cookie: the
 * account behind it decides which methods are on the table, and asking the
 * browser to name the account would turn this page into a way to ask which
 * methods any address has.
 */

import { redirect } from "next/navigation";
import { resolveSession } from "@/lib/session";
import { TwoFactorView } from "./two-factor-view";
import { pendingTwoFactorUserId } from "@/lib/two-factor-challenge";
import { rememberOffered } from "@/lib/session-risk/engine";
import { phoneCanApprove } from "@/lib/mobile/sign-in-approval";
import { canApproveFromBrowser } from "@/lib/device-approval";
import { clientIp } from "@/lib/request-context";
import { previewSignInSteps } from "@/lib/two-factor-policy-service";
import { challengeOptions, type ChallengeOptions } from "@/lib/two-factor-delivery";
import { alwaysAskSecondStepFor, securityProfileFor } from "@polaris/auth";
import { DEFAULT_TRUSTED_DEVICE_MS, rememberedDeviceMs } from "@polaris/core";

export const dynamic = "force-dynamic";

/** With no resolvable challenge there is nothing to describe, so the screen falls
 *  back to the authenticator - the one method that never depends on anything. */
const AUTHENTICATOR_ONLY: ChallengeOptions = {
    methods: [{ method: "totp", target: null }],
    preferred: "totp"
};

export default async function TwoFactorPage() {
    const userId = await pendingTwoFactorUserId();

    // Nothing left to answer, and a session already in hand. The fallback below
    // exists for somebody mid-sign-in whose challenge cannot be resolved from
    // here - it was never meant for somebody who is already in, and showing them
    // a code field that cannot succeed is a dead end with no way out of it.
    if (!userId && (await resolveSession().catch(() => null))) redirect("/");

    const [options, phoneApproval, steps, rememberMs, remember] = userId
        ? await Promise.all([
              challengeOptions(userId),
              Promise.all([
                  phoneCanApprove(userId),
                  // Unreadable, not offered: the code field still answers the challenge.
                  canApproveFromBrowser(userId).catch(() => false)
              ]).then(([phone, browser]) => phone || browser),
              previewSignInSteps(userId, await clientIp()),
              // How long "remember this device" would skip the second step for
              // this account, or 0 when it always asks - the same answer the
              // sign-in hooks enforce, so the box is not offered when it would
              // be turned off anyway. Unreadable, the box is not offered: the
              // challenge itself must still be answerable.
              Promise.all([securityProfileFor(userId), alwaysAskSecondStepFor(userId)])
                  .then(([profile, alwaysAsk]) => rememberedDeviceMs(profile, alwaysAsk))
                  .catch(() => 0),
              // Only a browser the account already knows is offered it
              // (lib/session-risk); a private window hides it on the page.
              rememberOffered(userId)
          ])
        : [AUTHENTICATOR_ONLY, false, 1, DEFAULT_TRUSTED_DEVICE_MS, false];
    return (
        <TwoFactorView
            options={options.methods.length > 0 ? options : AUTHENTICATOR_ONLY}
            phoneApproval={phoneApproval}
            steps={steps}
            rememberMs={rememberMs}
            rememberOffered={remember}
        />
    );
}
