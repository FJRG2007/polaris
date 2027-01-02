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
    const [receives, setReceives] = useState("");
    const [webhook, setWebhook] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    ui.useResetOnOpen(editing !== null, () => {
        setProjectId(current?.projectId ?? null);
        setDomain(current?.domain ?? domains[0] ?? "");
        setTrackOpens(current?.trackOpens ?? false);
        setTrackClicks(current?.trackClicks ?? false);
        setReceives(current?.receives.join(", ") ?? "");
        setWebhook(current?.webhook?.url ?? "");
        setError(null);
    });

    const addresses = addressesIn(receives);
    // The last one is still being typed until something follows it.
    const wrong = addresses.find((address) => !isAddressAt(address, domains));
    const badWebhook = webhook.trim() !== "" && !/^https?:\/\/[^\s/]+\S*$/i.test(webhook.trim());
    const blocked = !projectId || !domain || wrong !== undefined || (addresses.length > 0 && badWebhook);

    async function save(): Promise<void> {
        if (blocked || pending) return;
        setPending(true);
        setError(null);
        const answer = await allowSenderAction({
            serverId,
            projectId,
            domain,
            trackOpens,
            trackClicks,
            receives: addresses,
            webhook: webhook.trim()
        }).catch(() => ({ error: t("common.unreachable") }));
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
                    <Field
                        label={t("apps.receives")}
                        hint={t("apps.receivesHint")}
                        error={wrong ? t("apps.receivesWrong", { address: wrong }) : undefined}
                    >
                        {(id) => (
                            <ui.Input
                                id={id}
                                value={receives}
                                onChange={(event) => setReceives(event.target.value)}
                                placeholder={`support@${domain || "example.com"}`}
                                autoComplete="off"
                                spellCheck={false}
                                aria-invalid={wrong !== undefined}
                            />
                        )}
                    </Field>
                    {addresses.length > 0 ? (
                        <Field
                            label={t("apps.webhook")}
                            hint={t("apps.webhookHint")}
                            error={badWebhook ? t("apps.webhookWrong") : undefined}
                        >
                            {(id) => (
                                <ui.Input
                                    id={id}
                                    type="url"
                                    value={webhook}
                                    onChange={(event) => setWebhook(event.target.value)}
                                    placeholder="https://"
                                    autoComplete="off"
                                    spellCheck={false}
                                    aria-invalid={badWebhook}
                                />
                            )}
                        </Field>
                    ) : null}
                    {current?.receives.length && addresses.length === 0 ? (
                        <p className="rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-xs text-warning-ink">
                            {t("apps.stopReceiving")}
                        </p>
                    ) : null}
                    {error ? <p className="text-xs text-danger">{error}</p> : null}
                    <ui.DialogFooter>
                        <ui.Button type="button" variant="ghost" onClick={onClose}>
                            {tcommon("actions.cancel")}
                        </ui.Button>
                        <ui.Button type="submit" disabled={blocked || pending}>
                            {pending ? tcommon("actions.saving") : tcommon("actions.save")}
                        </ui.Button>
                    </ui.DialogFooter>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

const addressesIn = (typed: string) => [
    ...new Set(
        typed
            .toLowerCase()
            .split(/[\s,;]+/)
            .filter(Boolean)
    )
];

function isAddressAt(address: string, domains: readonly string[]): boolean {
    const at = address.lastIndexOf("@");
    return /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(address.slice(0, at)) && domains.includes(address.slice(at + 1));
}

const RECEIVING = `import { createHmac, timingSafeEqual } from "node:crypto";

export async function POST(request) {
    const body = await request.text();
    const time = request.headers.get("x-polaris-timestamp");
    const expected = "sha256=" + createHmac("sha256", process.env.POLARIS_EMAIL_WEBHOOK_SECRET)
        .update(\`\${time}.\${body}\`)
        .digest("hex");
    const given = request.headers.get("x-polaris-signature") ?? "";
    const genuine = given.length === expected.length
        && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    if (!genuine) return new Response(null, { status: 401 });

    const { data } = JSON.parse(body);
    const email = await fetch(\`\${process.env.POLARIS_EMAIL_URL}/received/\${data.id}\`, {
        headers: { Authorization: \`Bearer \${process.env.POLARIS_EMAIL_KEY}\` }
    }).then((answer) => answer.json());
    console.log(email.from.address, email.subject, email.text, email.attachments.length);
    return new Response(null, { status: 204 });
}`;

type Place = "project" | "outside" | "receive";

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
    const sending = `await fetch(${inside ? "process.env.POLARIS_EMAIL_URL" : JSON.stringify(url)}, {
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
                    <ui.DialogDescription>{t(place === "receive" ? "apps.receivingIntro" : "apps.howToBody")}</ui.DialogDescription>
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
                                { value: "outside", label: t("apps.fromOutside") },
                                { value: "receive", label: t("apps.receiving") }
                            ]}
                        />
                    </div>
                    <p className="text-[0.8125rem] text-muted-foreground">
                        {place === "receive"
                            ? t("apps.receivingBody")
                            : inside
                            ? t("apps.fromProjectBody")
                            : t.rich("apps.fromOutsideBody", {
                                  link: (chunks) => (
                                      <Link key="link" href="/account/api-keys" className="underline">
                                          {chunks}
                                      </Link>
                                  )
                              })}
                    </p>
                    <CodeView value={place === "receive" ? RECEIVING : sending} language="js" label={t("apps.code")} />
                </div>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
