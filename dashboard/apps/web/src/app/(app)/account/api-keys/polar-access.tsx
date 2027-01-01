"use client";

/**
 * Account > API keys, the Polar part: the client profiles a key or URL token is
 * held to (a system prompt, a pinned model, monthly ceilings) and the revocable
 * URL tokens. A key is given a profile on its own page; this is where the
 * profiles and the tokens are made and managed.
 *
 * A token's secret is shown once, in the dialog that made it, and is never read
 * back.
 */

import Link from "next/link";
import * as actions from "./polar-actions";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { apiRoot } from "@/lib/api-addresses";
import { useAppUrl } from "@/components/app-url";
import { gatewayBases, type GatewayBases } from "@/lib/polar/gateway/snippets";
import { useConfirm } from "@/components/confirm-dialog";
import { RelativeTime } from "@/components/relative-time";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { GatewayProfile, GatewayView, UrlTokenView } from "@/lib/polar/gateway/profiles";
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
    useToast,
    removingRow
} from "@polaris/ui";

const NONE = "none";

export function PolarKeyAccess({
    initial,
    apiHost,
    readOnly
}: {
    initial: GatewayView;
    /** The API's own hostname as a base URL, when it has a working one. */
    apiHost: string | null;
    readOnly: boolean;
}) {
    const format = useDisplayFormat();
    const t = useTranslations("account");
    const toast = useToast();
    const bases = gatewayBases(apiRoot(apiHost, useAppUrl()));
    const [view, setView] = useState(initial);
    const [pending, startTransition] = useTransition();
    const [confirm, confirmElement] = useConfirm();
    const [made, setMade] = useState<string | null>(null);
    const [adding, setAdding] = useState(false);
    const router = useRouter();
    const [creating, setCreating] = useState(false);

    const refresh = async () => {
        const result = await actions.refreshGateway();
        if (result.ok) setView(result.value);
    };
    const [leavingId, setLeavingId] = useState<string | null>(null);
    const run = (work: () => Promise<{ ok: boolean; error?: string }>, leaving?: string) => {
        // A token or profile being deleted: its row dims until the server has.
        setLeavingId(leaving ?? null);
        return new Promise<void>((done) =>
            startTransition(async () => {
                const result = await work();
                if (!result.ok)
                    toast.show({ title: result.error ?? t("apiKeys.polar.errors.invalid") });
                await refresh();
                setLeavingId(null);
                done();
            })
        );
    };

    const profileOptions = [
        { value: NONE, label: t("apiKeys.polar.profiles.none") },
        ...view.profiles.map((profile) => ({ value: profile.id, label: profile.name }))
    ];
    const profileName = (id: string | null) =>
        view.profiles.find((profile) => profile.id === id)?.name ?? null;

    return (
        <section className="flex min-w-0 flex-col gap-6">
            <div className="min-w-0">
                <h2 className="text-sm font-medium text-foreground">{t("apiKeys.polar.title")}</h2>
                <p className={settingType.hint}>{t("apiKeys.polar.hint")}</p>
            </div>

            <Part
                title={t("apiKeys.polar.tokens.title")}
                hint={t("apiKeys.polar.tokens.intro")}
                action={
                    readOnly ? null : (
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setCreating(true)}
                        >
                            {t("apiKeys.polar.tokens.new")}
                        </Button>
                    )
                }
            >
                {view.tokens.length === 0 ? (
                    <p className={cn(settingType.body, "px-3 py-3 text-muted-foreground")}>
                        {t("apiKeys.polar.tokens.empty")}
                    </p>
                ) : (
                    view.tokens.map((token) => (
                        <TokenRow
                            key={token.id}
                            item={token}
                            profile={profileName(token.profileId)}
                            readOnly={readOnly || pending}
                            onRevoke={async () => {
                                await confirm({
                                    title: t("apiKeys.polar.tokens.revokeTitle", {
                                        name: token.name
                                    }),
                                    description: t("apiKeys.polar.tokens.revokeHint"),
                                    confirmLabel: t("apiKeys.polar.revoke"),
                                    pendingLabel: t("apiKeys.polar.revoke"),
                                    danger: true,
                                    run: () => run(() => actions.revokeUrlToken(token.id), token.id)
                                });
                            }}
                            onDelete={() => run(() => actions.deleteUrlToken(token.id), token.id)}
                                leaving={leavingId === token.id}
                        />
                    ))
                )}
            </Part>

            <Part
                title={t("apiKeys.polar.profiles.title")}
                hint={t("apiKeys.polar.profiles.intro")}
                action={
                    readOnly ? null : (
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setAdding(true)}
                        >
                            {t("apiKeys.polar.profiles.new")}
                        </Button>
                    )
                }
            >
                {view.profiles.length === 0 ? (
                    <p className={cn(settingType.body, "px-3 py-3 text-muted-foreground")}>
                        {t("apiKeys.polar.profiles.empty")}
                    </p>
                ) : (
                    view.profiles.map((profile) => (
                        <li
                            key={profile.id}
                            inert={leavingId === profile.id || undefined}
                            className={cn(
                                "flex min-w-0 flex-wrap items-center gap-2 px-3 py-2",
                                leavingId === profile.id && removingRow
                            )}
                        >
                            <div className="flex min-w-0 flex-1 basis-48 flex-col">
                                <Link
                                    href={`/account/api-keys/apps/${profile.id}`}
                                    className={cn(
                                        settingType.body,
                                        "flex min-h-6 min-w-0 items-center gap-2 text-foreground pointer-coarse:min-h-11"
                                    )}
                                    title={profile.name}
                                >
                                    {profile.logo ? (
                                        <img src={profile.logo} alt="" className="size-5 shrink-0 rounded" />
                                    ) : null}
                                    <span className="truncate">{profile.name}</span>
                                </Link>
                                <p
                                    className={cn(
                                        settingType.small,
                                        "truncate text-muted-foreground"
                                    )}
                                >
                                    {[
                                        profile.systemPrompt.trim()
                                            ? t("apiKeys.polar.profiles.hasPrompt")
                                            : null,
                                        profile.model
                                            ? t("apiKeys.polar.profiles.pinned", {
                                                  model: profile.model
                                              })
                                            : null,
                                        profile.monthlyTokens !== null
                                            ? t("apiKeys.polar.profiles.tokenCap", {
                                                  count: profile.monthlyTokens
                                              })
                                            : null,
                                        profile.monthlyRequests !== null
                                            ? t("apiKeys.polar.profiles.requestCap", {
                                                  count: profile.monthlyRequests
                                              })
                                            : null,
                                        profile.monthlyUsd !== null
                                            ? t("apiKeys.polar.profiles.moneyCap", {
                                                  amount: format.currency(profile.monthlyUsd)
                                              })
                                            : null
                                    ]
                                        .filter(Boolean)
                                        .join(" · ") || t("apiKeys.polar.profiles.noRules")}
                                </p>
                            </div>
                            {!readOnly ? (
                                <div className="flex shrink-0 gap-1">
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        disabled={pending}
                                        onClick={async () => {
                                            await confirm({
                                                title: t("apiKeys.polar.profiles.deleteTitle", {
                                                    name: profile.name
                                                }),
                                                description: t("apiKeys.polar.profiles.deleteHint"),
                                                confirmLabel: t("apiKeys.polar.delete"),
                                                danger: true,
                                                run: () => run(() => actions.deleteProfile(profile.id), profile.id)
                                            });
                                        }}
                                    >
                                        {t("apiKeys.polar.delete")}
                                    </Button>
                                </div>
                            ) : null}
                        </li>
                    ))
                )}
            </Part>

            {creating ? (
                <TokenDialog
                    profiles={profileOptions}
                    onClose={() => setCreating(false)}
                    onMade={(secret) => {
                        setMade(secret);
                        setCreating(false);
                        void refresh();
                    }}
                />
            ) : null}
            {made ? (
                <SecretDialog secret={made} bases={bases} onClose={() => setMade(null)} />
            ) : null}
            {adding ? (
                <NewAppDialog
                    onClose={() => setAdding(false)}
                    onMade={(id) => router.push(`/account/api-keys/apps/${id}`)}
                />
            ) : null}
            {confirmElement}
        </section>
    );
}

function Part({
    title,
    hint,
    action,
    children
}: {
    title: string;
    hint: string;
    action: ReactNode;
    children: ReactNode;
}) {
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1 basis-56">
                    <h3 className="text-sm font-medium text-foreground">{title}</h3>
                    <p className={settingType.hint}>{hint}</p>
                </div>
                {action}
            </div>
            <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                {children}
            </ul>
        </section>
    );
}

function TokenRow({
    item,
    profile,
    readOnly,
    onRevoke,
    onDelete,
    leaving
}: {
    item: UrlTokenView;
    profile: string | null;
    readOnly: boolean;
    onRevoke: () => void;
    onDelete: () => void;
    leaving: boolean;
}) {
    const t = useTranslations("account");
    return (
        <li
            inert={leaving || undefined}
            className={cn(
                "flex min-w-0 flex-wrap items-center gap-2 px-3 py-2",
                leaving && removingRow
            )}
        >
            <div className="flex min-w-0 flex-1 basis-48 flex-col">
                <p className={cn(settingType.body, "truncate text-foreground")} title={item.name}>
                    {item.name}
                </p>
                <p className={cn(settingType.small, "truncate text-muted-foreground")}>
                    <code className="font-mono">{`${item.prefix}…${item.tail}`}</code>
                    {" · "}
                    {profile ?? t("apiKeys.polar.profiles.none")}
                    {item.orgName
                        ? ` · ${t("apiKeys.polar.madeFor", { org: item.orgName })}`
                        : null}
                    {" · "}
                    {!item.live
                        ? t("apiKeys.polar.notLive")
                        : item.lastUsedAt
                          ? t.rich("apiKeys.polar.lastUsed", {
                                time: () => <RelativeTime key="time" iso={item.lastUsedAt!} />
                            })
                          : t("apiKeys.polar.neverUsed")}
                </p>
            </div>
            {!readOnly ? (
                item.live ? (
                    <Button type="button" size="sm" variant="ghost" onClick={onRevoke}>
                        {t("apiKeys.polar.revoke")}
                    </Button>
                ) : (
                    <Button type="button" size="sm" variant="ghost" onClick={onDelete}>
                        {t("apiKeys.polar.delete")}
                    </Button>
                )
            ) : null}
        </li>
    );
}

function TokenDialog({
    profiles,
    onClose,
    onMade
}: {
    profiles: { value: string; label: string }[];
    onClose: () => void;
    onMade: (secret: string) => void;
}) {
    const t = useTranslations("account");
    const [name, setName] = useState("");
    const [profile, setProfile] = useState(NONE);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const submit = () =>
        startTransition(async () => {
            const result = await actions.createUrlToken({
                name,
                profileId: profile === NONE ? null : profile
            });
            if (!result.ok) setError(result.error);
            else onMade(result.value.secret);
        });
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("apiKeys.polar.tokens.new")}</DialogTitle>
                    <DialogDescription>{t("apiKeys.polar.tokens.newHint")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                        <span className="font-medium">{t("apiKeys.polar.name")}</span>
                        <Input
                            value={name}
                            maxLength={60}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </label>
                    <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                        <span className="font-medium">{t("apiKeys.polar.profiles.label")}</span>
                        <Select value={profile} options={profiles} onValueChange={setProfile} />
                    </label>
                    {error ? <p className={settingType.error}>{error}</p> : null}
                </div>
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose}>
                        {t("apiKeys.polar.cancel")}
                    </Button>
                    <Button type="button" disabled={pending || !name.trim()} onClick={submit}>
                        {t("apiKeys.polar.create")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** The URL token's secret, once, as the addresses it goes in. */
function SecretDialog({
    secret,
    bases,
    onClose
}: {
    secret: string;
    bases: GatewayBases;
    onClose: () => void;
}) {
    const t = useTranslations("account");
    const values = [
        {
            id: "openai",
            label: t("apiKeys.polar.secret.tokenOpenai"),
            value: `${bases.openai}/t/${secret}`
        },
        {
            id: "ollama",
            label: t("apiKeys.polar.secret.tokenOllama"),
            value: `${bases.ollama}/t/${secret}`
        }
    ];
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("apiKeys.polar.secret.title")}</DialogTitle>
                    <DialogDescription>{t("apiKeys.polar.secret.once")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    {values.map((entry) => (
                        <div key={entry.id} className="flex min-w-0 flex-col gap-1">
                            <p className={cn(settingType.body, "font-medium")}>{entry.label}</p>
                            <div className="flex min-w-0 items-center gap-2 rounded-md bg-field px-2 py-1">
                                <code
                                    className={cn(
                                        settingType.small,
                                        "min-w-0 flex-1 break-all font-mono"
                                    )}
                                >
                                    {entry.value}
                                </code>
                                <CopyButton value={entry.value} label={entry.label} />
                            </div>
                        </div>
                    ))}
                </div>
                <DialogFooter>
                    <Button type="button" onClick={onClose}>
                        {t("apiKeys.polar.done")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
/** Names a new app; everything else is set on its page. */
function NewAppDialog({
    onClose,
    onMade
}: {
    onClose: () => void;
    onMade: (id: string) => void;
}) {
    const t = useTranslations("account");
    const [name, setName] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const submit = () =>
        startTransition(async () => {
            const result = await actions.saveProfile(null, { name });
            if (!result.ok) setError(result.error);
            else onMade(result.value.id);
        });
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("apiKeys.polar.profiles.new")}</DialogTitle>
                    <DialogDescription>{t("apiKeys.polar.appPage.newAppHint")}</DialogDescription>
                </DialogHeader>
                <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                    <span className="font-medium">{t("apiKeys.polar.name")}</span>
                    <Input
                        value={name}
                        maxLength={60}
                        onChange={(event) => setName(event.target.value)}
                    />
                    {error ? <span className={settingType.error}>{error}</span> : null}
                </label>
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose}>
                        {t("apiKeys.polar.cancel")}
                    </Button>
                    <Button type="button" disabled={pending || !name.trim()} onClick={submit}>
                        {t("apiKeys.polar.create")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
