"use client";

/**
 * The account's own history, with a filter for the session it came from.
 *
 * The session filter is a URL parameter rather than local state, so the session
 * list can link straight to one device's history and so a reader can hand that
 * view to themselves on another screen. Everything else - the area, the phrase,
 * the time range, the paging and the export - is the feed every audit screen
 * shares; the session is this screen's own question.
 */

import { Select } from "@polaris/ui";
import { useCallback, useState } from "react";
import { AuditFeed } from "@/components/audit-feed";
import { useRouter, useSearchParams } from "next/navigation";
import { useDisplayFormat } from "@/components/display-format";
import type { AuditEntry } from "@/lib/audit-query";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { sessionName, type DisplayFormat } from "@polaris/core";

/** The filter value standing for no narrowing at all. Radix refuses an empty
 *  option value, so the "everything" choice is named rather than blank. */
const ALL = "all";

/** The value the API answers to for the entries that came from no session. */
const NO_SESSION = "none";

const PATH = "/account/activity";

interface ActivitySession {
    id: string;
    /** What the session is called, or null once it has ended and nothing names it. */
    label: string | null;
    current: boolean;
    lastAt: string | null;
}

/**
 * How one session reads in the filter and in the table's own column.
 *
 * The name leads and the device follows it, because a filter listing "Chrome on
 * Windows" three times is a filter nobody can pick from. The name is derived
 * from the id here rather than sent with the row: it is a pure function of
 * something the payload already carries, so shipping it would be shipping a
 * second copy of the same fact.
 */
function sessionLabel(
    session: ActivitySession,
    format: DisplayFormat,
    t: NamespaceTranslator<"account">
): string {
    if (session.id === NO_SESSION) return t("activity.outside");
    const name = sessionName(session.id);
    // Nothing names a session that has ended, so the row has to. The derived name
    // still leads - it is what this session was called in the list while it was
    // live, which is how somebody recognizes it here - but it cannot stand on its
    // own, or a session that is gone reads exactly like one still signed in.
    if (!session.label) {
        return session.lastAt
            ? t("activity.signedOutOn", { name, date: format.date(session.lastAt) })
            : t("activity.signedOut", { name });
    }
    return session.current
        ? t("activity.thisDevice", { name, label: session.label })
        : t("activity.named", { name, label: session.label });
}

/**
 * Why Polaris ended one of this account's sessions, in words, for the entries
 * that record it. The sign-in page stays vague about it on purpose - it is
 * public - so this line is where the owner learns which rule it was. Null for
 * every other entry, which keeps its generic target line.
 */
export function endedDetail(
    entry: Pick<AuditEntry, "action" | "metadata">,
    t: NamespaceTranslator<"account">
): string | null {
    switch (entry.action) {
        case "account.signin.blocked": {
            let metadata: { reason?: unknown; rule?: unknown } = {};
            try {
                metadata = entry.metadata ? (JSON.parse(entry.metadata) as typeof metadata) : {};
            } catch {
                // An entry whose metadata does not parse still says it was refused.
            }
            if (metadata.reason === "enforced") return t("activity.ended.enforced");
            return typeof metadata.rule === "string" && metadata.rule
                ? t("activity.ended.rule", { rule: metadata.rule })
                : t("activity.ended.ruleUnnamed");
        }
        case "account.device.refused":
            return t("activity.ended.device");
        case "account.session.compromised":
            return t("activity.ended.compromised");
        case "account.session.expired":
            return t("activity.ended.expired");
        case "account.lockdown.refused-signin":
            return t("activity.ended.lockdown");
        default:
            return null;
    }
}

export function ActivityView() {
    const router = useRouter();
    const params = useSearchParams();
    const format = useDisplayFormat();
    const t = useTranslations("account");
    const selected = params.get("session") ?? ALL;
    const [sessions, setSessions] = useState<ActivitySession[]>([]);

    // The sessions ride on the first page, so the filter learns them from the
    // same request that brings the rows rather than asking twice.
    const onPage = useCallback((body: unknown) => {
        const listed = (body as { sessions?: unknown }).sessions;
        if (Array.isArray(listed)) setSessions(listed as ActivitySession[]);
    }, []);

    const names = new Map(
        sessions.map((session) => [session.id, sessionLabel(session, format, t)])
    );

    const sessionTitle = (sessionId: string | null) =>
        names.get(sessionId ?? NO_SESSION) ?? t("activity.signedOutSession");

    function filterBy(value: string) {
        const next = new URLSearchParams(params.toString());
        if (value === ALL) next.delete("session");
        else next.set("session", value);
        const query = next.toString();
        router.replace(query ? `${PATH}?${query}` : PATH, { scroll: false });
    }

    return (
        <AuditFeed
            endpoint="/api/account/activity"
            exportEndpoint="/api/account/activity/export"
            path={PATH}
            cacheKey="account.activity"
            contextLabel={t("activity.session")}
            emptyLabel={selected === ALL ? t("activity.empty") : t("activity.emptySession")}
            showActor={false}
            timeline={{
                sessionTitle,
                sessionHref: (sessionId) => `${PATH}?session=${sessionId ?? NO_SESSION}`
            }}
            context={(entry) => sessionTitle(entry.sessionId)}
            // The sentence says what happened; a raw target id adds nothing to it.
            detail={(entry) => endedDetail(entry, t) ?? ""}
            extra={{ key: "session", value: selected === ALL ? null : selected }}
            onPage={onPage}
            ownFilter={
                <Select
                    value={selected}
                    onValueChange={filterBy}
                    aria-label={t("activity.filter")}
                    className="h-8 w-full sm:w-72"
                    options={[
                        { value: ALL, label: t("activity.allSessions") },
                        ...sessions.map((session) => ({
                            value: session.id,
                            label: sessionLabel(session, format, t)
                        }))
                    ]}
                />
            }
        />
    );
}
