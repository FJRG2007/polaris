"use client";

/** Letting a project send email, and the code that sends one. */

import Link from "next/link";
import { useState } from "react";
import * as ui from "@polaris/ui";
import { Field } from "../ui-bits";
import { CodeView } from "@/components/json-view";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { allowSenderAction, appMailProjectsAction } from "../actions";
import type { SenderView } from "@/lib/mail-server/app-mail/senders";

const loadProjects = ({ query, cursor }: { query: string; cursor: string | null }) =>
    appMailProjectsAction({ query, cursor });

export function AllowProjectDialog({
    serverId,
    domains,
    editing,
    onClose,
    onSaved
}: {
    serverId: string;
    domains: readonly string[];
    editing: SenderView | "new" | null;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useTranslations("mailServer");
    const tcommon = useTranslations("common");
    const current = editing === "new" ? null : editing;
    const [projectId, setProjectId] = useState<string | null>(null);
    const [domain, setDomain] = useState("");
    const [trackOpens, setTrackOpens] = useState(false);
    const [trackClicks, setTrackClicks] = useState(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    ui.useResetOnOpen(editing !== null, () => {
        setProjectId(current?.projectId ?? null);
        setDomain(current?.domain ?? domains[0] ?? "");
        setTrackOpens(current?.trackOpens ?? false);
        setTrackClicks(current?.trackClicks ?? false);
        setError(null);
    });

    async function save(): Promise<void> {
        if (!projectId || !domain || pending) return;
        setPending(true);
        setError(null);
        const answer = await allowSenderAction({ serverId, projectId, domain, trackOpens, trackClicks }).catch(
            () => ({ error: t("common.unreachable") })
        );
        setPending(false);
        if (answer.error) return setError(answer.error);
        onClose();
        onSaved();
    }

    return (
        <ui.Dialog open={editing !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
            <ui.DialogContent className="w-[min(32rem,95vw)] max-w-[min(32rem,95vw)]">
                <ui.DialogHeader>
                    <ui.DialogTitle>{current ? current.project : t("apps.allow")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("apps.allowBody")}</ui.DialogDescription>
                </ui.DialogHeader>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void save();
                    }}
                >
                    {current ? null : (
                        <Field label={t("apps.columns.project")} required>
                            {(id) => (
                                <ui.AsyncSelect
                                    id={id}
                                    load={loadProjects}
                                    cacheKey="app-mail-projects"
                                    itemValue={(project) => project.id}
                                    itemLabel={(project) => project.name}
                                    value={projectId}
                                    onValueChange={setProjectId}
                                    placeholder={t("apps.chooseProject")}
                                    searchPlaceholder={t("apps.searchProjects")}
                                    emptyText={t("apps.noProjects")}
                                />
                            )}
                        </Field>
                    )}
                    <Field label={t("dns.domain")} required hint={domain ? t("apps.domainHint", { domain }) : undefined}>
                        {(id) => (
                            <ui.Select
                                id={id}
                                value={domain}
                                onValueChange={setDomain}
                                options={domains.map((name) => ({ value: name, label: name }))}
                            />
                        )}
                    </Field>
                    <ui.SettingRow id="app-mail-trackOpens" label={t("apps.trackOpens")} hint={t("apps.trackOpensHint")}>
                        <ui.Switch
                            checked={trackOpens}
                            onChange={setTrackOpens}
                            aria-label={t("apps.trackOpens")}
                        />
                    </ui.SettingRow>
                    <ui.SettingRow id="app-mail-trackClicks" label={t("apps.trackClicks")} hint={t("apps.trackClicksHint")}>
                        <ui.Switch
                            checked={trackClicks}
                            onChange={setTrackClicks}
                            aria-label={t("apps.trackClicks")}
                        />
                    </ui.SettingRow>
                    {error ? <p className="text-xs text-danger">{error}</p> : null}
                    <ui.DialogFooter>
                        <ui.Button type="button" variant="ghost" onClick={onClose}>
                            {tcommon("actions.cancel")}
                        </ui.Button>
                        <ui.Button type="submit" disabled={!projectId || !domain || pending}>
                            {pending ? tcommon("actions.saving") : tcommon("actions.save")}
                        </ui.Button>
                    </ui.DialogFooter>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

type Place = "project" | "outside";

export function HowToSendDialog({
    open,
    onOpenChange,
    url,
    domain
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    url: string;
    domain: string;
}) {
    const t = useTranslations("mailServer");
    const [place, setPlace] = useState<Place>("project");
    const inside = place === "project";
    const code = `await fetch(${inside ? "process.env.POLARIS_EMAIL_URL" : JSON.stringify(url)}, {
    method: "POST",
    headers: {
        Authorization: \`Bearer \${process.env.${inside ? "POLARIS_EMAIL_KEY" : "POLARIS_API_KEY"}}\`,
        "Content-Type": "application/json",
        "Idempotency-Key": "order-1042"
    },
    body: JSON.stringify({
        from: "Orders <orders@${domain}>",
        to: "ana@example.com",
        subject: "Your order is on its way",
        html: "<p>It arrives tomorrow.</p>"
    })
});`;
    return (
        <ui.Dialog open={open} onOpenChange={onOpenChange}>
            <ui.DialogContent className="w-[min(42rem,95vw)] max-w-[min(42rem,95vw)]">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("apps.howTo")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("apps.howToBody")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    <div className="flex">
                        <ui.SegmentedControl
                            aria-label={t("apps.howTo")}
                            size="sm"
                            value={place}
                            onValueChange={setPlace}
                            options={[
                                { value: "project", label: t("apps.fromProject") },
                                { value: "outside", label: t("apps.fromOutside") }
                            ]}
                        />
                    </div>
                    <p className="text-[0.8125rem] text-muted-foreground">
                        {inside
                            ? t("apps.fromProjectBody")
                            : t.rich("apps.fromOutsideBody", {
                                  link: (chunks) => (
                                      <Link key="link" href="/account/api-keys" className="underline">
                                          {chunks}
                                      </Link>
                                  )
                              })}
                    </p>
                    <CodeView value={code} language="js" label={t("apps.code")} />
                </div>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
