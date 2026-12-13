"use server";

/**
 * Claim an invite. The email is fixed by the invite; the recipient sets their
 * name, username and password, and presents whatever else the invite asks for -
 * a code instead of a link, a one-time password, or both.
 *
 * The address the request came from is read here rather than taken from the
 * client: it is half of what decides whether the invite may be claimed at all.
 */

import { prisma } from "@polaris/db";
import { captchaRefusal, noteActionFailure } from "@/lib/captcha/action-guard";
import { clientIp } from "@/lib/request-context";
import { liftBanOnSignIn } from "@/lib/waf-intel-service";
import { passwordIsBreached } from "@/lib/pwned-passwords";
import { claimInvite, resolveInvite } from "@/lib/invite-service";
import { getTranslations } from "@/lib/i18n/request";
import { validationMessage } from "@/components/i18n/validation-message";
import { claimInviteSchema, inviteCodeField, INVITE_REFUSALS, type InviteProfilePreset } from "@polaris/core";

/**
 * Check an invitation code before asking its holder for anything else. Answers
 * with the address the invite is for, so the join form can name it, and with
 * whether a one-time password is still owed.
 */
export async function lookupInviteCodeAction(
    input: unknown,
    proof?: unknown
): Promise<{
    invite?: { email: string; needsPassword: boolean; orgName: string | null; profile: InviteProfilePreset };
    error?: string;
}> {
    const t = await getTranslations("auth");
    const tv = await getTranslations("validation");
    const refused = await captchaRefusal(proof);
    if (refused) return { error: refused };
    const parsed = inviteCodeField.safeParse(input);
    if (!parsed.success) {
        const issue = parsed.error.issues[0]?.message;
        return {
            error:
                issue === undefined ? t("invite.errors.invalidCode") : validationMessage(tv, issue)
        };
    }
    const { invite, refusal } = await resolveInvite({ code: parsed.data }, await clientIp());
    if (!invite) {
        // A code that does not exist is a guess: the next proof is made harder.
        if ((refusal ?? "unavailable") === "unavailable") await noteActionFailure();
        return { error: validationMessage(tv, INVITE_REFUSALS[refusal ?? "unavailable"]) };
    }
    return {
        invite: {
            email: invite.email,
            needsPassword: invite.needsPassword,
            orgName: invite.orgName,
            profile: invite.profile
        }
    };
}

export async function acceptInviteAction(
    input: unknown,
    proof?: unknown
): Promise<{ email?: string; error?: string }> {
    const t = await getTranslations("auth");
    const tv = await getTranslations("validation");
    const refused = await captchaRefusal(proof);
    if (refused) return { error: refused };
    const parsed = claimInviteSchema.safeParse(input);
    if (!parsed.success) {
        const issue = parsed.error.issues[0]?.message;
        return {
            error:
                issue === undefined ? t("invite.errors.invalidInput") : validationMessage(tv, issue)
        };
    }
    const { token, code, oneTimePassword, name, username, email, password } = parsed.data;
    if (!token && !code) return { error: t("invite.errors.missingToken") };
    // Checked here as well as in the browser, because the browser is not the
    // enforcement point. Unknown answers pass: an outage at somebody else's API
    // must never be the reason an invited person cannot join.
    if (await passwordIsBreached(password)) return { error: tv("passwordBreached") };

    const ip = await clientIp();
    const result = await claimInvite({
        token: token || undefined,
        code: code || undefined,
        oneTimePassword: oneTimePassword || undefined,
        name,
        username,
        email: email || undefined,
        password,
        ip
    });
    if (result.refusal) {
        if (result.refusal === "unavailable" || result.refusal === "password") await noteActionFailure();
        return { error: validationMessage(tv, INVITE_REFUSALS[result.refusal]) };
    }
    if (result.error) return { error: result.error };
    // An accepted invite is a person with an account on this address: a reputation
    // verdict about it, which describes whoever else shares it, stops applying now
    // rather than after the sign-in that follows.
    if (result.email) {
        const account = await prisma.user.findUnique({
            where: { email: result.email },
            select: { id: true }
        });
        if (account) await liftBanOnSignIn(ip, account.id, "invite");
    }
    return { email: result.email };
}
