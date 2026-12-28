"use client";

/**
 * Who to invite to a guest network and when their access runs. Times are on the
 * inviter's clock. An end-to-end encrypted conversation takes its card sealed
 * here, as sharing a Wi-Fi network does.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Field } from "../../../router-field";
import * as actions from "./invite-actions";
import { escapeLabel } from "@/lib/chat/game-server-card";
import * as sealedChat from "@/lib/chat/e2ee/sealed-chat";
import { inviteSchema } from "@/lib/router/portal/schema";
import { useStepUpGate } from "@/components/use-step-up-gate";
import { useTranslations } from "@/components/i18n/i18n-provider";

type Source = "people" | "friends" | "group";

const SEARCH = {
    people: actions.searchInviteePeopleAction,
    friends: actions.searchInviteeFriendsAction,
    group: actions.searchInviteeGroupsAction
} as const;

/** Now, as the date field writes it: local time without a zone. */
const localNow = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

const instant = (value: string) => (value ? new Date(value).toISOString() : null);

export function InviteForm({
    routerId,
    networkId,
    onCancel,
    onInvited
}: {
    routerId: string;
    networkId: string;
    onCancel: () => void;
    onInvited: (said: string, problem: string | null) => void;
}) {
    const t = useTranslations("router");
    const chat = useTranslations("chat");
    const gate = useStepUpGate("router-wifi");
    const [source, setSource] = useState<Source>("people");
    const [people, setPeople] = useState<string[]>([]);
    const [group, setGroup] = useState<string | null>(null);
    const [startsAt, setStartsAt] = useState("");
    const [endsAt, setEndsAt] = useState("");
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const candidate = {
        r: routerId,
        n: networkId,
        who: source === "group" ? { kind: "group", groupId: group ?? "" } : { kind: "people", userIds: people },
        startsAt: instant(startsAt),
        endsAt: instant(endsAt)
    };
    const parsed = inviteSchema.safeParse(candidate);
    const issues = parsed.success ? [] : parsed.error.issues;
    const badWindow = issues.some((one) => one.path[0] === "endsAt");
    const tooMany = issues.some((one) => one.message === "tooMany");

    const load = async ({ query, cursor }: { query: string; cursor: string | null }) =>
        SEARCH[source]({ query, cursor });
    const picker = {
        id: "invite-who",
        load,
        cacheKey: `router:portal:invite:${source}`,
        itemValue: (item: actions.Choice) => item.id,
        itemLabel: (item: actions.Choice) => item.name,
        itemDetail: (item: actions.Choice) => item.detail,
        placeholder: t(`portal.invite.placeholder.${source}`),
        searchPlaceholder: t("portal.invite.search"),
        emptyText: t(`portal.invite.empty.${source}`)
    };

    async function seal(sent: actions.SentInvites) {
        const what = sent.seal;
        if (!what) return 0;
        // This page is not Chat, so it turns sealed chat on the way Chat does.
        sealedChat.configureSealedChat(what.userId, { held: what.e2ee === "held" });
        sealedChat.prepareSealedDevice();
        const { ssid, security, password, hidden } = what.credentials;
        let lost = 0;
        for (const channelId of sent.toSeal) {
            try {
                await sealedChat.sendSealedMessage({
                    channelId,
                    clientKey: crypto.randomUUID(),
                    body: escapeLabel(chat("wifiCard.inviteLabel", { name: ssid })) || "Wi-Fi",
                    wifi: { ssid, security, password, hidden, sentAt: Date.now(), guest: what.guest }
                });
            } catch (caught) {
                console.warn("polaris: a guest invitation card was not sealed:", caught);
                lost += 1;
            }
        }
        return lost;
    }

    async function submit() {
        if (sending || !parsed.success) return;
        setSending(true);
        setError(null);
        try {
            const answer = await gate.run(() => actions.inviteGuestsAction(candidate));
            if (answer === null) return;
            if (answer.error !== undefined) return setError(answer.error);
            const lost = await seal(answer);
            const problems = answer.undelivered.map((one) =>
                t("portal.invite.undelivered", { name: one.name, reason: one.reason })
            );
            if (lost) problems.push(t("portal.invite.unsealed", { count: lost }));
            onInvited(t("portal.invite.sent", { count: answer.count }), problems.join(" ") || null);
        } catch {
            setError(t("errors.generic"));
        } finally {
            setSending(false);
        }
    }

    // The proof takes the form's place: it has fields of its own.
    if (gate.pending) return <div className="rounded-lg border border-border p-3">{gate.panel}</div>;

    return (
        <form
            className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-3"
            onSubmit={(event) => {
                event.preventDefault();
                void submit();
            }}
        >
            <p className="text-sm text-muted-foreground">{t("portal.invite.body")}</p>
            <div className="flex min-w-0 flex-wrap gap-1">
                {(["people", "friends", "group"] as const).map((one) => (
                    <ui.Button
                        key={one}
                        type="button"
                        size="sm"
                        variant={source === one ? "secondary" : "ghost"}
                        aria-pressed={source === one}
                        onClick={() => {
                            setSource(one);
                            setPeople([]);
                            setGroup(null);
                        }}
                    >
                        {t(`portal.invite.source.${one}`)}
                    </ui.Button>
                ))}
            </div>
            <Field
                id="invite-who"
                label={`${t("portal.invite.who")}${(source === "group" ? group : people.length) ? "" : " *"}`}
                error={tooMany ? t("portal.invite.errors.tooMany") : null}
            >
                {source === "group" ? (
                    <ui.AsyncSelect<actions.Choice> {...picker} value={group} onValueChange={setGroup} />
                ) : (
                    <ui.AsyncMultiSelect<actions.Choice> {...picker} values={people} onValuesChange={setPeople} />
                )}
            </Field>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <Field id="invite-start" label={t("portal.invite.from")} hint={t("portal.invite.fromHint")}>
                    <ui.DateInput
                        id="invite-start"
                        mode="datetime"
                        value={startsAt}
                        onValueChange={setStartsAt}
                        min={localNow()}
                    />
                </Field>
                <Field
                    id="invite-end"
                    label={t("portal.invite.until")}
                    hint={t("portal.invite.untilHint")}
                    error={badWindow ? t("portal.invite.errors.badWindow") : null}
                >
                    <ui.DateInput
                        id="invite-end"
                        mode="datetime"
                        value={endsAt}
                        onValueChange={setEndsAt}
                        min={startsAt || localNow()}
                    />
                </Field>
            </div>
            {error ? (
                <p role="alert" className="text-xs text-danger">
                    {error}
                </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
                <ui.Button type="button" variant="ghost" size="sm" onClick={onCancel}>
                    {t("portal.back")}
                </ui.Button>
                <ui.Button type="submit" size="sm" aria-disabled={sending || !parsed.success}>
                    {t("portal.invite.send")}
                </ui.Button>
            </div>
        </form>
    );
}
