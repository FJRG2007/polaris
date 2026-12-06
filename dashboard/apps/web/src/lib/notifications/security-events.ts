/**
 * Telling somebody their account's protection changed.
 *
 * Every one of these is something an attacker holding the account would do
 * early - move the address the resets go to, take a passkey off, mint a key that
 * outlives the session - and the owner learning about it late is the whole
 * problem. So the alert is raised from the audit trail rather than from each
 * screen: an action worth writing to the log is worth telling the account about,
 * and hanging it there means a new security action is one line in this table
 * instead of a notification somebody has to remember to add.
 *
 * Deliberately only changes. A refused sign-in, a wrong PIN, a failed recovery
 * answer - those are attempts rather than modifications, they are noisy, and
 * they are already written to the history the account can read.
 *
 * The `account.security` event is critical, so the record always reaches the
 * bell however the rules are set. That is the point of it: the first thing worth
 * doing with a stolen account is muting the alarm.
 */

import { notify } from "./dispatch";
import { wordsFor } from "./notice-words";
import { deviceNoticeKey } from "./session-events";
import type { NamespaceKey } from "@/lib/i18n/types";

interface SecurityChange {
    /** What happened, as the recipient reads it: its key in the `notices` catalog. */
    key: NamespaceKey<"notices">;
    /** The screen it was done on, so the alert lands where it can be undone. */
    href: string;
}

const SECURITY = "/account/security";
const TWO_FACTOR = "/account/security/two-factor";
const PASSKEYS = "/account/security/passkeys";
const RECOVERY = "/account/security/recovery";
const SESSIONS = "/account/sessions";
const VAULT_SETTINGS = "/vault/settings";

/**
 * The audit actions that change how an account is protected. An action that is
 * not here raises nothing, which is what keeps the ordinary log - a file
 * uploaded, a container restarted - out of the security alert.
 */
const SECURITY_CHANGES: Readonly<Record<string, SecurityChange>> = {
    "account.password.changed": { key: "security.account_password_changed", href: SECURITY },
    "account.password.recovered": { key: "security.account_password_recovered", href: SECURITY },
    "account.recovery.completed": { key: "security.account_recovery_completed", href: SECURITY },
    "account.pin.set": { key: "security.account_pin_set", href: SECURITY },
    "account.pin.cleared": { key: "security.account_pin_cleared", href: SECURITY },
    "account.security-questions.set": {
        key: "security.account_security_questions_set",
        href: RECOVERY
    },
    "account.security-questions.cleared": {
        key: "security.account_security_questions_cleared",
        href: RECOVERY
    },
    "account.phone.set": { key: "security.account_phone_set", href: SECURITY },
    "account.phone.verified": { key: "security.account_phone_verified", href: SECURITY },
    "account.phone.removed": { key: "security.account_phone_removed", href: SECURITY },
    "account.2fa.methods-updated": { key: "security.account_2fa_methods_updated", href: TWO_FACTOR },
    "account.2fa.backup-codes-issued": {
        key: "security.account_2fa_backup_codes_issued",
        href: RECOVERY
    },
    "account.2fa.trusted-device-revoked": {
        key: "security.account_2fa_trusted_device_revoked",
        href: SESSIONS
    },
    "account.2fa.trusted-devices-revoked": {
        key: "security.account_2fa_trusted_devices_revoked",
        href: SESSIONS
    },
    // A sealed-chat device taken off the account by hand on the sessions page.
    "account.chat-device.removed": { key: "security.chat_device_removed", href: SESSIONS },
    "account.passkey.removed": { key: "security.account_passkey_removed", href: PASSKEYS },
    "account.passkey.added": { key: "security.account_passkey_added", href: PASSKEYS },
    "vault.passkey.added": { key: "security.vault_passkey_added", href: VAULT_SETTINGS },
    "vault.passkey.removed": { key: "security.vault_passkey_removed", href: VAULT_SETTINGS },
    "vault.passkeys.reset": { key: "security.vault_passkeys_reset", href: VAULT_SETTINGS },
    "account.login-approval.enabled": {
        key: "security.account_login_approval_enabled",
        href: TWO_FACTOR
    },
    "account.login-approval.disabled": {
        key: "security.account_login_approval_disabled",
        href: TWO_FACTOR
    },
    "account.new-device-grace.updated": {
        key: "security.account_new_device_grace_updated",
        href: SECURITY
    },
    "account.session-limits.updated": {
        key: "security.account_session_limits_updated",
        href: SECURITY
    },
    "account.session-binding.updated": {
        key: "security.account_session_binding_updated",
        href: SECURITY
    },
    // The pin itself, not the refusal it later causes. A session being refused
    // has its own alert, with the whole account of who turned up - see
    // notifications/session-breach.
    "account.session.pinned": { key: "security.account_session_pinned", href: SESSIONS },
    "account.extension.pinned": { key: "security.account_extension_pinned", href: SESSIONS },
    "account.successor.set": { key: "security.account_successor_set", href: RECOVERY },
    "account.successor.cleared": { key: "security.account_successor_cleared", href: RECOVERY },
    "connection.signin.allowed": { key: "security.connection_signin_allowed", href: SECURITY },
    "connection.signin.refused": { key: "security.connection_signin_refused", href: SECURITY },
    "account.signin-rules.updated": {
        key: "security.account_signin_rules_updated",
        href: "/account/access"
    },
    "account.access-group.created": {
        key: "security.account_access_group_created",
        href: "/account/access"
    },
    "account.access-group.updated": {
        key: "security.account_access_group_updated",
        href: "/account/access"
    },
    "account.access-group.deleted": {
        key: "security.account_access_group_deleted",
        href: "/account/access"
    },
    "account.email.added": { key: "security.account_email_added", href: "/account/details" },
    "account.email.removed": { key: "security.account_email_removed", href: "/account/details" },
    "account.email.primary-changed": {
        key: "security.account_email_primary_changed",
        href: "/account/details"
    },
    "account.api-key.created": {
        key: "security.account_api_key_created",
        href: "/account/api-keys"
    },
    "account.api-key.updated": {
        key: "security.account_api_key_updated",
        href: "/account/api-keys"
    },
    "account.api-key.revoked": {
        key: "security.account_api_key_revoked",
        href: "/account/api-keys"
    },
    "account.api-key.deleted": {
        key: "security.account_api_key_deleted",
        href: "/account/api-keys"
    },
    "account.ai-key.added": { key: "security.account_ai_key_added", href: "/polar/settings/providers" },
    "account.ai-key.deleted": { key: "security.account_ai_key_deleted", href: "/polar/settings/providers" },
    // An assistant connected over MCP is a credential like a key, made by a
    // different door; one ended because its token turned up twice means
    // somebody else held it.
    "account.oauth.connected": {
        key: "security.account_oauth_connected",
        href: "/account/assistants"
    },
    "account.oauth.updated": {
        key: "security.account_oauth_updated",
        href: "/account/assistants"
    },
    "account.oauth.ip-rule-changed": {
        key: "security.account_oauth_ip_rule_changed",
        href: "/account/assistants"
    },
    "account.oauth.network-exception-changed": {
        key: "security.account_oauth_network_exception_changed",
        href: "/account/assistants"
    },
    "account.oauth.replay-detected": {
        key: "security.account_oauth_replay_detected",
        href: "/account/assistants"
    }
};

/** What the alert says under the headline. The same line every time, because the
 *  answer to all of them is the same and it is the only one that matters. */

/**
 * Raise the alert for one audited action, when that action changed how the
 * account is protected. Anything else is ignored, so this can sit on the audit
 * trail as a whole.
 *
 * `userId` is the account whose protection changed, which is the actor on every
 * one of these: they are all things a person does to their own account.
 */
export async function notifySecurityChange(userId: string | null, action: string): Promise<void> {
    const change = SECURITY_CHANGES[action];
    if (!userId || !change) return;
    const t = await wordsFor(userId, "notices");
    await notify({
        userId,
        event: "account.security",
        title: t(change.key),
        body: t("security.advice"),
        href: change.href
    });
}

/**
 * Tell an account about its number being proved by somebody else: `taken` when
 * it moved to the account that entered the code, `kept` when it stayed because
 * it was this account's only way to finish signing in. Neither names the other
 * account - only that somebody now receives messages at the number.
 */
export async function notifyPhoneClaimed(userId: string, phone: string, outcome: "taken" | "kept"): Promise<void> {
    const t = await wordsFor(userId, "notices");
    await notify({
        userId,
        event: "account.security",
        title:
            outcome === "taken"
                ? t("security.account_phone_taken", { phone })
                : t("security.account_phone_contested", { phone }),
        body: outcome === "taken" ? t("security.account_phone_taken_body") : t("security.account_phone_contested_body"),
        href: "/account/details"
    });
}

/**
 * Tell an account a new device joined its sealed chats (`registerDevice`). It
 * joins each conversation's group as it opens it, so it reads what is sent
 * from then on; what came before opens only with the account's chat key
 * (BUG-0232). So a device that said it has no chat key gets an alert that says
 * earlier messages stay locked there until unlocked in a chat on it, where the
 * unlock is offered in place (BUG-0295). Either alert lands on the sessions
 * page, where the device can be removed.
 */
export async function notifySealedDeviceAdded(userId: string, holdsAccountKey = true, sessionId?: string): Promise<void> {
    const t = await wordsFor(userId, "notices");
    await notify({
        userId,
        event: "account.security",
        title: t("security.chat_device_added"),
        body: t(holdsAccountKey ? "security.chat_device_added_body" : "security.chat_device_added_no_key_body"),
        href: SESSIONS,
        // The device's sign-in alert, rewritten to say it, rather than a second alert (BUG-0313).
        ...(sessionId ? { condition: deviceNoticeKey(sessionId), resurface: true } : {})
    });
}

/**
 * Tell an account that one of its signed-in devices asked for its end-to-end
 * key (`device-handover.ts`): which browser and system, from where, and when,
 * on every other device, landing on the sessions page where it is removed.
 * `strict` says it waits for an approval instead of receiving the key.
 *
 * With the session that asked, it rewrites that session's sign-in alert in
 * place, back to unread, instead of raising a second one (BUG-0313): the
 * person was told of the sign-in already, and now that same notice says the
 * device reads the encrypted chats. Answers whether the bell holds it, which
 * is what spares the device the separate "New device added" notice.
 * `resurface: false` rewrites it without putting it back to unread, for a
 * change the person made themselves (approving the device in strict mode).
 */
export async function notifyKeyDeviceAdded(
    userId: string,
    origin: string,
    at: Date,
    strict = false,
    sessionId?: string,
    resurface = true
): Promise<boolean> {
    const t = await wordsFor(userId, "notices");
    const report = await notify({
        userId,
        event: "account.security",
        title: t(strict ? "security.key_device_waiting" : "security.key_device_added"),
        body: t(strict ? "security.key_device_waiting_body" : "security.key_device_added_body", { origin, at: at.toISOString().slice(0, 16).replace("T", " ") + " UTC" }),
        href: SESSIONS,
        ...(sessionId ? { condition: deviceNoticeKey(sessionId), resurface } : {})
    });
    return report.inapp !== "off" && report.inapp !== "refused";
}
