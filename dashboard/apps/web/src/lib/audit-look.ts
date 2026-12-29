/**
 * What kind of thing an audit entry is, and whether it deserves a second look:
 * the icon and the color a timeline draws it with.
 */

export type AuditKind =
    | "signIn"
    | "signOut"
    | "newDevice"
    | "risk"
    | "refused"
    | "key"
    | "session"
    | "account"
    | "files"
    | "other";

export type AuditTone = "danger" | "warning" | "info" | "neutral";

export interface AuditLook {
    readonly kind: AuditKind;
    readonly tone: AuditTone;
}

const DANGER = /compromised|breach|replay|device-lost|\.taken/;
const REFUSED = /refused|blocked|denied|failed|lockdown/;
const WARNING =
    /revoked|expired|reconfirm|limit-ended|disconnected|disabled|removed|deleted|cleared|recovery/;
const KEYS = /password|passkey|\.pin\.|api-key|two-factor|security|phone|email|oauth|\.key/;

export function auditLook(action: string, metadata = ""): AuditLook {
    if (DANGER.test(action)) return { kind: "risk", tone: "danger" };
    if (REFUSED.test(action)) return { kind: "refused", tone: "danger" };
    if (action === "account.signin") {
        return metadata.includes('"newDevice"')
            ? { kind: "newDevice", tone: "warning" }
            : { kind: "signIn", tone: "info" };
    }
    if (action.startsWith("account.signin.")) return { kind: "signIn", tone: "warning" };
    if (action === "account.session.risk") return { kind: "risk", tone: "warning" };
    if (action === "account.session.signed-out") return { kind: "signOut", tone: "neutral" };
    const tone: AuditTone = WARNING.test(action) ? "warning" : "neutral";
    if (action.startsWith("account.session")) return { kind: "session", tone };
    if (action.startsWith("account.") || action.startsWith("auth.")) {
        return { kind: KEYS.test(action) ? "key" : "account", tone };
    }
    if (action.startsWith("drive.")) return { kind: "files", tone };
    return { kind: "other", tone };
}
