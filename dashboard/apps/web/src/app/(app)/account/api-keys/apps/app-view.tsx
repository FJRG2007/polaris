"use client";

/**
 * An app's page. First what a program needs (its keys and a ready snippet),
 * then trying it, what it used, and its settings.
 */

import Link from "next/link";
import { AppForm } from "../app-form";
import * as actions from "./app-actions";
import { AppTrySection } from "./app-try";
import * as gateway from "../polar-actions";
import { useRouter } from "next/navigation";
import { AppUsageSection } from "./app-usage";
import { apiRoot } from "@/lib/api-addresses";
import { useAppUrl } from "@/components/app-url";
import { useConfirm } from "@/components/confirm-dialog";
import { RelativeTime } from "@/components/relative-time";
import type { AppPageData } from "@/lib/polar/gateway/app-page";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AppConnectionChoice } from "@/lib/polar/gateway/app-rules";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { gatewayBases, gatewaySnippets } from "@/lib/polar/gateway/snippets";
import {
    Button,
    CopyButton,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    cn,
    settingType,
    useToast
} from "@polaris/ui";

const SNIPPETS = ["env", "curl", "node", "openai"] as const;
type SnippetChoice = (typeof SNIPPETS)[number];

export function AppView({
    initial,
    models,
    apiHost,
    readOnly
}: {
    initial: AppPageData;
    models: string[];
    apiHost: string | null;
    readOnly: boolean;
}) {
    const t = useTranslations("account");
    const toast = useToast();
    const router = useRouter();
    const bases = gatewayBases(apiRoot(apiHost, useAppUrl()));
    const [data, setData] = useState(initial);
    const [choices, setChoices] = useState<AppConnectionChoice[] | null>(null);
    const [snippet, setSnippet] = useState<SnippetChoice>("env");
    const [naming, setNaming] = useState<string | null>(null);
    const [secret, setSecret] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const [confirm, confirmElement] = useConfirm();
    const { profile, keys } = data;
    useEffect(() => {
        let gone = false;
        void gateway.appChoices(initial.profile.id).then((result) => {
            if (gone) return;
            if (result.ok) setChoices(result.value);
            else toast.show({ title: result.error });
        });
        return () => {
            gone = true;
        };
    }, []);

    const refresh = async () => {
        const result = await actions.readApp(profile.id);
        if (result.ok) setData(result.value);
    };
    const run = (work: () => Promise<{ ok: boolean; error?: string; value?: unknown }>) =>
        new Promise<void>((done) =>
            startTransition(async () => {
                const result = await work();
                if (!result.ok)
                    toast.show({ title: result.error ?? t("apiKeys.polar.errors.invalid") });
                else if (typeof result.value === "string") {
                    setSecret(result.value);
                    setNaming(null);
                }
                await refresh();
                done();
            })
        );

    const model = profile.app?.aliases[0]?.name ?? "auto";
    const env = `POLAR_API_KEY=your-key\nOPENAI_BASE_URL=${bases.openai}\nOPENAI_API_KEY=$POLAR_API_KEY`;
    const code =
        snippet === "env"
            ? env
            : (gatewaySnippets(bases, model).find((entry) => entry.id === snippet)?.code ?? env);

    return (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
            <div className="flex min-w-0 flex-col gap-1">
                <Link
                    data-swipe-back
                    href="/account/api-keys"
                    className={cn(
                        settingType.small,
                        "w-fit text-muted-foreground no-underline hover:text-foreground"
                    )}
                >
                    {t("apiKeys.page.title")}
                </Link>
                <div className="flex min-w-0 items-center gap-2">
                    {profile.logo ? (
                        <img
                            src={profile.logo}
                            alt=""
                            className="size-8 shrink-0 rounded-md border border-border"
                        />
                    ) : null}
                    <h1
                        className="min-w-0 truncate text-[1.0625rem] font-semibold tracking-tight"
                        title={profile.name}
                    >
                        {profile.name}
                    </h1>
                </div>
                {profile.app?.purpose ? (
                    <p className={cn(settingType.body, "break-words text-muted-foreground")}>
                        {profile.app.purpose}
                    </p>
                ) : null}
            </div>

            <Section
                title={t("apiKeys.polar.appPage.keys")}
                action={
                    readOnly ? null : (
                        <Button type="button" size="sm" onClick={() => setNaming("")}>
                            {t("apiKeys.polar.appPage.newKey")}
                        </Button>
                    )
                }
            >
                {keys.length === 0 ? (
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {t("apiKeys.polar.appPage.noKeys")}
                    </p>
                ) : (
                    <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                        {keys.map((key) => (
                            <li
                                key={key.id}
                                className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2"
                            >
                                <div className="flex min-w-0 flex-1 basis-48 flex-col">
                                    <p className={cn(settingType.body, "truncate")} title={key.name}>
                                        {key.name}
                                    </p>
                                    <p
                                        className={cn(
                                            settingType.small,
                                            "truncate text-muted-foreground"
                                        )}
                                    >
                                        <code className="font-mono">{key.hint}</code>
                                        {" · "}
                                        {!key.live ? (
                                            t("apiKeys.polar.notLive")
                                        ) : key.lastUsedAt ? (
                                            <RelativeTime iso={key.lastUsedAt} />
                                        ) : (
                                            t("apiKeys.polar.neverUsed")
                                        )}
                                    </p>
                                </div>
                                {!readOnly && key.live ? (
                                    <div className="flex shrink-0 gap-1">
                                        {key.kind === "api_key" ? (
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="ghost"
                                                disabled={pending}
                                                onClick={() =>
                                                    void confirm({
                                                        title: t("apiKeys.polar.appPage.rotateTitle", {
                                                            name: key.name
                                                        }),
                                                        description: t("apiKeys.polar.appPage.rotateHint"),
                                                        confirmLabel: t("apiKeys.polar.appPage.rotate"),
                                                        danger: true,
                                                        run: () =>
                                                            run(() => actions.rotateAppKey(profile.id, key.id))
                                                    })
                                                }
                                            >
                                                {t("apiKeys.polar.appPage.rotate")}
                                            </Button>
                                        ) : null}
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            disabled={pending}
                                            onClick={() =>
                                                void confirm({
                                                    title: t("apiKeys.polar.tokens.revokeTitle", {
                                                        name: key.name
                                                    }),
                                                    description: t("apiKeys.polar.appPage.revokeHint"),
                                                    confirmLabel: t("apiKeys.polar.revoke"),
                                                    danger: true,
                                                    run: () =>
                                                        run(() =>
                                                            key.kind === "api_key"
                                                                ? actions.revokeAppKey(profile.id, key.id)
                                                                : gateway.revokeUrlToken(key.id)
                                                        )
                                                })
                                            }
                                        >
                                            {t("apiKeys.polar.revoke")}
                                        </Button>
                                    </div>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </Section>

            <Section
                title={t("apiKeys.polar.appPage.connect")}
                action={
                    <Select
                        aria-label={t("apiKeys.polar.appPage.connect")}
                        value={snippet}
                        options={SNIPPETS.map((id) => ({
                            value: id,
                            label: t(`apiKeys.polar.appPage.snippets.${id}`)
                        }))}
                        onValueChange={(value) => setSnippet(value as SnippetChoice)}
                    />
                }
            >
                <div className="flex min-w-0 items-start gap-2 rounded-md bg-field p-3">
                    <pre
                        className={cn(
                            settingType.small,
                            "min-w-0 flex-1 overflow-x-auto overscroll-contain font-mono"
                        )}
                    >
                        {code}
                    </pre>
                    <CopyButton value={code} label={t("apiKeys.polar.appPage.copy")} />
                </div>
            </Section>

            <Section title={t("apiKeys.polar.appPage.tryIt")}>
                <AppTrySection
                    profile={profile}
                    choices={choices}
                    readOnly={readOnly}
                    onDone={() => void refresh()}
                />
            </Section>

            <Section title={t("apiKeys.polar.appPage.usage")}>
                <AppUsageSection usage={data.usage} choices={choices} />
            </Section>

            <Section title={t("apiKeys.polar.appPage.settings")}>
                <AppForm
                    profile={profile}
                    models={models}
                    choices={choices}
                    readOnly={readOnly}
                    onSaved={() => void refresh()}
                />
            </Section>

            {readOnly ? null : (
                <Button
                    type="button"
                    variant="ghost"
                    className="w-fit text-danger-ink"
                    disabled={pending}
                    onClick={() =>
                        void confirm({
                            title: t("apiKeys.polar.profiles.deleteTitle", { name: profile.name }),
                            description: t("apiKeys.polar.profiles.deleteHint"),
                            confirmLabel: t("apiKeys.polar.delete"),
                            danger: true,
                            run: async () => {
                                const result = await gateway.deleteProfile(profile.id);
                                if (result.ok) router.push("/account/api-keys");
                                else toast.show({ title: result.error });
                            }
                        })
                    }
                >
                    {t("apiKeys.polar.appPage.deleteApp")}
                </Button>
            )}

            {naming !== null ? (
                <Dialog open onOpenChange={(open) => !open && setNaming(null)}>
                    <DialogContent>
                        <DialogHeader>
                            <DialogTitle>{t("apiKeys.polar.appPage.newKey")}</DialogTitle>
                            <DialogDescription>
                                {t("apiKeys.polar.appPage.newKeyHint")}
                            </DialogDescription>
                        </DialogHeader>
                        <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                            <span className="font-medium">{t("apiKeys.polar.name")}</span>
                            <Input
                                value={naming}
                                maxLength={60}
                                onChange={(event) => setNaming(event.target.value)}
                            />
                        </label>
                        <DialogFooter>
                            <Button type="button" variant="ghost" onClick={() => setNaming(null)}>
                                {t("apiKeys.polar.cancel")}
                            </Button>
                            <Button
                                type="button"
                                disabled={pending || !naming.trim()}
                                onClick={() =>
                                    void run(() => actions.createAppKey(profile.id, naming))
                                }
                            >
                                {t("apiKeys.polar.create")}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            ) : null}
            {secret ? (
                <Dialog open onOpenChange={(open) => !open && setSecret(null)}>
                    <DialogContent>
                        <DialogHeader>
                            <DialogTitle>{t("apiKeys.polar.secret.title")}</DialogTitle>
                            <DialogDescription>{t("apiKeys.polar.secret.once")}</DialogDescription>
                        </DialogHeader>
                        <div className="flex min-w-0 items-center gap-2 rounded-md bg-field px-2 py-1">
                            <code className={cn(settingType.small, "min-w-0 flex-1 break-all font-mono")}>
                                {secret}
                            </code>
                            <CopyButton value={secret} label={t("apiKeys.polar.appPage.copy")} />
                        </div>
                        <DialogFooter>
                            <Button type="button" onClick={() => setSecret(null)}>
                                {t("apiKeys.polar.done")}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            ) : null}
            {confirmElement}
        </div>
    );
}

function Section({
    title,
    action,
    children
}: {
    title: string;
    action?: ReactNode;
    children: ReactNode;
}) {
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-foreground">{title}</h2>
                {action}
            </div>
            {children}
        </section>
    );
}
