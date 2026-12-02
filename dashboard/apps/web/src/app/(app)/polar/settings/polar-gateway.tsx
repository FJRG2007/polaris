"use client";

/**
 * Polar settings > API: Polar as a gateway other programs call. The addresses
 * each kind of client is pointed at, the person's gateway keys and revocable
 * URL tokens, the client profiles those are held to (a system prompt, a
 * pinned model, monthly ceilings), ready setups for the common clients, and -
 * for an administrator - the deployment's response cache and Ollama options.
 *
 * A key or token's secret is shown once, in the dialog that made it, and is
 * never read back. The snippets read the key from an environment variable,
 * so a copied snippet carries no secret.
 */

import * as actions from "./gateway-actions";
import { useState, useTransition, type ReactNode } from "react";
import { useAppUrl } from "@/components/app-url";
import { useConfirm } from "@/components/confirm-dialog";
import { RelativeTime } from "@/components/relative-time";
import { CodeView } from "@/components/json-view";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { GatewayKeyView, GatewayProfile, GatewayView, UrlTokenView } from "@/lib/polar/gateway/profiles";
import { CACHE_LIMITS, OLLAMA_MODES, type GatewaySettings, type OllamaMode } from "@/lib/polar/gateway/settings-shape";
import { SNIPPET_IDS, gatewayBases, gatewaySnippets, type SnippetId } from "@/lib/polar/gateway/snippets";
import { API_KEY_EXPIRY_CHOICES } from "@polaris/core";
import {
    Button,
    Card,
    CardBody,
    CopyButton,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Switch,
    Textarea,
    cn,
    settingType,
    useToast
} from "@polaris/ui";

const NONE = "none";

export function PolarGateway({
    initial,
    models,
    options,
    readOnly
}: {
    initial: GatewayView;
    /** The model ids a profile may pin, at most a thousand. */
    models: string[];
    /** The deployment's options, for an administrator; null for anybody else. */
    options: GatewaySettings | null;
    readOnly: boolean;
}) {
    const t = useTranslations("polar");
    const toast = useToast();
    const origin = useAppUrl();
    const bases = gatewayBases(origin);
    const [view, setView] = useState(initial);
    const [pending, startTransition] = useTransition();
    const [confirm, confirmElement] = useConfirm();
    const [made, setMade] = useState<{ kind: "key" | "token"; secret: string } | null>(null);
    const [editing, setEditing] = useState<GatewayProfile | "new" | null>(null);
    const [creating, setCreating] = useState<"key" | "token" | null>(null);

    const refresh = async () => {
        const result = await actions.refreshGateway();
        if (result.ok) setView(result.value);
    };
    const run = (work: () => Promise<{ ok: boolean; error?: string }>) =>
        startTransition(async () => {
            const result = await work();
            if (!result.ok) toast.show({ title: result.error ?? t("gatewayApi.errors.invalid") });
            await refresh();
        });

    const profileOptions = [
        { value: NONE, label: t("gatewayApi.profiles.none") },
        ...view.profiles.map((profile) => ({ value: profile.id, label: profile.name }))
    ];
    const profileName = (id: string | null) => view.profiles.find((profile) => profile.id === id)?.name ?? null;

    return (
        <section className="flex min-w-0 flex-col gap-8">
            <div className="min-w-0">
                <h2 className="text-sm font-medium text-foreground">{t("gatewayApi.title")}</h2>
                <p className={settingType.hint}>{t("gatewayApi.intro")}</p>
            </div>

            <Addresses bases={bases} ollama={options?.ollama.mode ?? null} />

            <Part
                title={t("gatewayApi.keys.title")}
                hint={t("gatewayApi.keys.intro")}
                action={
                    readOnly ? null : (
                        <Button type="button" size="sm" variant="outline" onClick={() => setCreating("key")}>
                            {t("gatewayApi.keys.new")}
                        </Button>
                    )
                }
            >
                {view.keys.length === 0 ? (
                    <p className={cn(settingType.body, "px-3 py-3 text-muted-foreground")}>{t("gatewayApi.keys.empty")}</p>
                ) : (
                    view.keys.map((key) => (
                        <KeyRow
                            key={key.id}
                            item={key}
                            profiles={profileOptions}
                            readOnly={readOnly || pending}
                            onProfile={(profileId) => run(() => actions.setKeyProfile(key.id, profileId))}
                            onRevoke={async () => {
                                const sure = await confirm({
                                    title: t("gatewayApi.keys.revokeTitle", { name: key.name }),
                                    description: t("gatewayApi.keys.revokeHint"),
                                    confirmLabel: t("gatewayApi.revoke"),
                                    danger: true
                                });
                                if (sure) run(() => actions.revokeGatewayKey(key.id));
                            }}
                        />
                    ))
                )}
            </Part>

            <Part
                title={t("gatewayApi.tokens.title")}
                hint={t("gatewayApi.tokens.intro")}
                action={
                    readOnly ? null : (
                        <Button type="button" size="sm" variant="outline" onClick={() => setCreating("token")}>
                            {t("gatewayApi.tokens.new")}
                        </Button>
                    )
                }
            >
                {view.tokens.length === 0 ? (
                    <p className={cn(settingType.body, "px-3 py-3 text-muted-foreground")}>{t("gatewayApi.tokens.empty")}</p>
                ) : (
                    view.tokens.map((token) => (
                        <TokenRow
                            key={token.id}
                            item={token}
                            profile={profileName(token.profileId)}
                            readOnly={readOnly || pending}
                            onRevoke={async () => {
                                const sure = await confirm({
                                    title: t("gatewayApi.tokens.revokeTitle", { name: token.name }),
                                    description: t("gatewayApi.tokens.revokeHint"),
                                    confirmLabel: t("gatewayApi.revoke"),
                                    danger: true
                                });
                                if (sure) run(() => actions.revokeUrlToken(token.id));
                            }}
                            onDelete={() => run(() => actions.deleteUrlToken(token.id))}
                        />
                    ))
                )}
            </Part>

            <Part
                title={t("gatewayApi.profiles.title")}
                hint={t("gatewayApi.profiles.intro")}
                action={
                    readOnly ? null : (
                        <Button type="button" size="sm" variant="outline" onClick={() => setEditing("new")}>
                            {t("gatewayApi.profiles.new")}
                        </Button>
                    )
                }
            >
                {view.profiles.length === 0 ? (
                    <p className={cn(settingType.body, "px-3 py-3 text-muted-foreground")}>{t("gatewayApi.profiles.empty")}</p>
                ) : (
                    view.profiles.map((profile) => (
                        <li key={profile.id} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
                            <div className="flex min-w-0 flex-1 basis-48 flex-col">
                                <p className={cn(settingType.body, "truncate text-foreground")} title={profile.name}>
                                    {profile.name}
                                </p>
                                <p className={cn(settingType.small, "truncate text-muted-foreground")}>
                                    {[
                                        profile.systemPrompt.trim() ? t("gatewayApi.profiles.hasPrompt") : null,
                                        profile.model ? t("gatewayApi.profiles.pinned", { model: profile.model }) : null,
                                        profile.monthlyTokens !== null
                                            ? t("gatewayApi.profiles.tokenCap", { count: profile.monthlyTokens })
                                            : null,
                                        profile.monthlyRequests !== null
                                            ? t("gatewayApi.profiles.requestCap", { count: profile.monthlyRequests })
                                            : null
                                    ]
                                        .filter(Boolean)
                                        .join(" · ") || t("gatewayApi.profiles.noRules")}
                                </p>
                            </div>
                            {!readOnly ? (
                                <div className="flex shrink-0 gap-1">
                                    <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(profile)}>
                                        {t("gatewayApi.edit")}
                                    </Button>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        disabled={pending}
                                        onClick={async () => {
                                            const sure = await confirm({
                                                title: t("gatewayApi.profiles.deleteTitle", { name: profile.name }),
                                                description: t("gatewayApi.profiles.deleteHint"),
                                                confirmLabel: t("gatewayApi.delete"),
                                                danger: true
                                            });
                                            if (sure) run(() => actions.deleteProfile(profile.id));
                                        }}
                                    >
                                        {t("gatewayApi.delete")}
                                    </Button>
                                </div>
                            ) : null}
                        </li>
                    ))
                )}
            </Part>

            <Snippets bases={bases} models={models} />

            {options ? <AdminOptions initial={options} readOnly={readOnly} /> : null}

            {creating ? (
                <CreateDialog
                    kind={creating}
                    profiles={profileOptions}
                    onClose={() => setCreating(null)}
                    onMade={(secret) => {
                        setMade({ kind: creating, secret });
                        setCreating(null);
                        void refresh();
                    }}
                />
            ) : null}
            {made ? <SecretDialog made={made} origin={origin} onClose={() => setMade(null)} /> : null}
            {editing ? (
                <ProfileDialog
                    profile={editing === "new" ? null : editing}
                    models={models}
                    onClose={() => setEditing(null)}
                    onSaved={() => {
                        setEditing(null);
                        void refresh();
                    }}
                />
            ) : null}
            {confirmElement}
        </section>
    );
}

function Part({ title, hint, action, children }: { title: string; hint: string; action: ReactNode; children: ReactNode }) {
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1 basis-56">
                    <h3 className="text-sm font-medium text-foreground">{title}</h3>
                    <p className={settingType.hint}>{hint}</p>
                </div>
                {action}
            </div>
            <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">{children}</ul>
        </section>
    );
}

/** The four addresses, each with what it is for. */
function Addresses({ bases, ollama }: { bases: ReturnType<typeof gatewayBases>; ollama: OllamaMode | null }) {
    const t = useTranslations("polar");
    const rows = [
        { id: "openai", title: t("gatewayApi.addresses.openai"), hint: t("gatewayApi.addresses.openaiHint"), url: bases.openai },
        { id: "anthropic", title: t("gatewayApi.addresses.anthropic"), hint: t("gatewayApi.addresses.anthropicHint"), url: bases.anthropic },
        { id: "gemini", title: t("gatewayApi.addresses.gemini"), hint: t("gatewayApi.addresses.geminiHint"), url: bases.gemini },
        { id: "ollama", title: t("gatewayApi.addresses.ollama"), hint: t("gatewayApi.addresses.ollamaHint"), url: bases.ollama }
    ];
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="min-w-0">
                <h3 className="text-sm font-medium text-foreground">{t("gatewayApi.addresses.title")}</h3>
                <p className={settingType.hint}>{t("gatewayApi.addresses.intro")}</p>
            </div>
            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                {rows.map((row) => (
                    <li key={row.id} className="flex min-w-0 flex-col gap-1 px-3 py-2">
                        <p className={cn(settingType.body, "text-foreground")}>{row.title}</p>
                        <p className={settingType.hint}>{row.hint}</p>
                        {row.id === "ollama" && ollama ? (
                            <p className={settingType.hint}>{t(`gatewayApi.addresses.ollamaMode.${ollama}`)}</p>
                        ) : null}
                        <div className="flex min-w-0 items-center gap-2 rounded-md bg-field px-2 py-1">
                            <code className={cn(settingType.small, "min-w-0 flex-1 truncate font-mono")} title={row.url}>
                                {row.url}
                            </code>
                            <CopyButton value={row.url} label={row.title} />
                        </div>
                    </li>
                ))}
            </ul>
        </section>
    );
}

function KeyRow({
    item,
    profiles,
    readOnly,
    onProfile,
    onRevoke
}: {
    item: GatewayKeyView;
    profiles: { value: string; label: string }[];
    readOnly: boolean;
    onProfile: (profileId: string | null) => void;
    onRevoke: () => void;
}) {
    const t = useTranslations("polar");
    return (
        <li className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
            <div className="flex min-w-0 flex-1 basis-48 flex-col">
                <p className={cn(settingType.body, "truncate text-foreground")} title={item.name}>
                    {item.name}
                </p>
                <p className={cn(settingType.small, "truncate text-muted-foreground")}>
                    <code className="font-mono">{`${item.prefix}…${item.tail ?? ""}`}</code>
                    {" · "}
                    {!item.live ? (
                        t("gatewayApi.notLive")
                    ) : item.lastUsedAt ? (
                        t.rich("gatewayApi.lastUsed", { time: () => <RelativeTime key="time" iso={item.lastUsedAt!} /> })
                    ) : (
                        t("gatewayApi.neverUsed")
                    )}
                </p>
            </div>
            <Select
                value={item.profileId ?? NONE}
                options={profiles}
                disabled={readOnly || !item.live}
                onValueChange={(value) => onProfile(value === NONE ? null : value)}
                aria-label={t("gatewayApi.profiles.label")}
                className="h-8 w-44 min-w-0 shrink"
            />
            {!readOnly && item.live ? (
                <Button type="button" size="sm" variant="ghost" onClick={onRevoke}>
                    {t("gatewayApi.revoke")}
                </Button>
            ) : null}
        </li>
    );
}

function TokenRow({
    item,
    profile,
    readOnly,
    onRevoke,
    onDelete
}: {
    item: UrlTokenView;
    profile: string | null;
    readOnly: boolean;
    onRevoke: () => void;
    onDelete: () => void;
}) {
    const t = useTranslations("polar");
    return (
        <li className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
            <div className="flex min-w-0 flex-1 basis-48 flex-col">
                <p className={cn(settingType.body, "truncate text-foreground")} title={item.name}>
                    {item.name}
                </p>
                <p className={cn(settingType.small, "truncate text-muted-foreground")}>
                    <code className="font-mono">{`${item.prefix}…${item.tail}`}</code>
                    {" · "}
                    {profile ?? t("gatewayApi.profiles.none")}
                    {" · "}
                    {!item.live ? (
                        t("gatewayApi.notLive")
                    ) : item.lastUsedAt ? (
                        t.rich("gatewayApi.lastUsed", { time: () => <RelativeTime key="time" iso={item.lastUsedAt!} /> })
                    ) : (
                        t("gatewayApi.neverUsed")
                    )}
                </p>
            </div>
            {!readOnly ? (
                item.live ? (
                    <Button type="button" size="sm" variant="ghost" onClick={onRevoke}>
                        {t("gatewayApi.revoke")}
                    </Button>
                ) : (
                    <Button type="button" size="sm" variant="ghost" onClick={onDelete}>
                        {t("gatewayApi.delete")}
                    </Button>
                )
            ) : null}
        </li>
    );
}

function CreateDialog({
    kind,
    profiles,
    onClose,
    onMade
}: {
    kind: "key" | "token";
    profiles: { value: string; label: string }[];
    onClose: () => void;
    onMade: (secret: string) => void;
}) {
    const t = useTranslations("polar");
    const [name, setName] = useState("");
    const [profile, setProfile] = useState(NONE);
    const [days, setDays] = useState("90");
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const submit = () =>
        startTransition(async () => {
            const profileId = profile === NONE ? null : profile;
            const result =
                kind === "key"
                    ? await actions.createGatewayKey({ name, profileId, expiresInDays: Number(days) })
                    : await actions.createUrlToken({ name, profileId });
            if (!result.ok) setError(result.error);
            else onMade(result.value.secret);
        });
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{kind === "key" ? t("gatewayApi.keys.new") : t("gatewayApi.tokens.new")}</DialogTitle>
                    <DialogDescription>
                        {kind === "key" ? t("gatewayApi.keys.newHint") : t("gatewayApi.tokens.newHint")}
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                        <span className="font-medium">{t("gatewayApi.name")}</span>
                        <Input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
                    </label>
                    <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                        <span className="font-medium">{t("gatewayApi.profiles.label")}</span>
                        <Select value={profile} options={profiles} onValueChange={setProfile} />
                    </label>
                    {kind === "key" ? (
                        <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                            <span className="font-medium">{t("gatewayApi.keys.expires")}</span>
                            <Select
                                value={days}
                                onValueChange={setDays}
                                options={API_KEY_EXPIRY_CHOICES.map((choice) => ({
                                    value: String(choice),
                                    label: choice === 0 ? t("gatewayApi.keys.never") : t("gatewayApi.keys.days", { count: choice })
                                }))}
                            />
                        </label>
                    ) : null}
                    {error ? <p className={settingType.error}>{error}</p> : null}
                </div>
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose}>
                        {t("gatewayApi.cancel")}
                    </Button>
                    <Button type="button" disabled={pending || !name.trim()} onClick={submit}>
                        {t("gatewayApi.create")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** The secret, once. A URL token is shown as the addresses it goes in. */
function SecretDialog({
    made,
    origin,
    onClose
}: {
    made: { kind: "key" | "token"; secret: string };
    origin: string;
    onClose: () => void;
}) {
    const t = useTranslations("polar");
    const base = origin.replace(/\/+$/, "");
    const values =
        made.kind === "key"
            ? [{ id: "key", label: t("gatewayApi.secret.key"), value: made.secret }]
            : [
                  { id: "openai", label: t("gatewayApi.secret.tokenOpenai"), value: `${base}/api/v1/t/${made.secret}` },
                  { id: "ollama", label: t("gatewayApi.secret.tokenOllama"), value: `${base}/api/ollama/t/${made.secret}` }
              ];
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("gatewayApi.secret.title")}</DialogTitle>
                    <DialogDescription>{t("gatewayApi.secret.once")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    {values.map((entry) => (
                        <div key={entry.id} className="flex min-w-0 flex-col gap-1">
                            <p className={cn(settingType.body, "font-medium")}>{entry.label}</p>
                            <div className="flex min-w-0 items-center gap-2 rounded-md bg-field px-2 py-1">
                                <code className={cn(settingType.small, "min-w-0 flex-1 break-all font-mono")}>{entry.value}</code>
                                <CopyButton value={entry.value} label={entry.label} />
                            </div>
                        </div>
                    ))}
                </div>
                <DialogFooter>
                    <Button type="button" onClick={onClose}>
                        {t("gatewayApi.done")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** A whole number from a field, or null when it is empty. */
function countOf(text: string): number | null | "bad" {
    const trimmed = text.trim();
    if (!trimmed) return null;
    const value = Number(trimmed);
    return Number.isInteger(value) && value > 0 ? value : "bad";
}

function ProfileDialog({
    profile,
    models,
    onClose,
    onSaved
}: {
    profile: GatewayProfile | null;
    models: string[];
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useTranslations("polar");
    const [name, setName] = useState(profile?.name ?? "");
    const [prompt, setPrompt] = useState(profile?.systemPrompt ?? "");
    const [model, setModel] = useState(profile?.model ?? NONE);
    const [tokens, setTokens] = useState(profile?.monthlyTokens?.toString() ?? "");
    const [requests, setRequests] = useState(profile?.monthlyRequests?.toString() ?? "");
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const modelOptions = [
        { value: NONE, label: t("gatewayApi.profiles.anyModel") },
        ...[...new Set([...(profile?.model ? [profile.model] : []), ...models])].map((id) => ({ value: id, label: id }))
    ];
    const submit = () => {
        const monthlyTokens = countOf(tokens);
        const monthlyRequests = countOf(requests);
        if (monthlyTokens === "bad" || monthlyRequests === "bad") {
            setError(t("gatewayApi.errors.wholeNumber"));
            return;
        }
        startTransition(async () => {
            const result = await actions.saveProfile(profile?.id ?? null, {
                name,
                systemPrompt: prompt,
                model: model === NONE ? null : model,
                monthlyTokens,
                monthlyRequests
            });
            if (!result.ok) setError(result.error);
            else onSaved();
        });
    };
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{profile ? t("gatewayApi.profiles.editTitle") : t("gatewayApi.profiles.new")}</DialogTitle>
                    <DialogDescription>{t("gatewayApi.profiles.editHint")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                        <span className="font-medium">{t("gatewayApi.name")}</span>
                        <Input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
                    </label>
                    <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                        <span className="font-medium">{t("gatewayApi.profiles.prompt")}</span>
                        <Textarea
                            value={prompt}
                            maxLength={20_000}
                            rows={5}
                            placeholder={t("gatewayApi.profiles.promptPlaceholder")}
                            onChange={(event) => setPrompt(event.target.value)}
                        />
                        <span className={settingType.hint}>{t("gatewayApi.profiles.promptHint")}</span>
                    </label>
                    <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                        <span className="font-medium">{t("gatewayApi.profiles.model")}</span>
                        <Select value={model} options={modelOptions} onValueChange={setModel} />
                    </label>
                    <div className="flex flex-wrap gap-3">
                        <label className={cn(settingType.body, "flex min-w-0 flex-1 basis-40 flex-col gap-1.5")}>
                            <span className="font-medium">{t("gatewayApi.profiles.monthlyTokens")}</span>
                            <Input inputMode="numeric" value={tokens} placeholder={t("gatewayApi.profiles.noCap")} onChange={(event) => setTokens(event.target.value)} />
                        </label>
                        <label className={cn(settingType.body, "flex min-w-0 flex-1 basis-40 flex-col gap-1.5")}>
                            <span className="font-medium">{t("gatewayApi.profiles.monthlyRequests")}</span>
                            <Input inputMode="numeric" value={requests} placeholder={t("gatewayApi.profiles.noCap")} onChange={(event) => setRequests(event.target.value)} />
                        </label>
                    </div>
                    {error ? <p className={settingType.error}>{error}</p> : null}
                </div>
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose}>
                        {t("gatewayApi.cancel")}
                    </Button>
                    <Button type="button" disabled={pending || !name.trim()} onClick={submit}>
                        {t("gatewayApi.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function Snippets({ bases, models }: { bases: ReturnType<typeof gatewayBases>; models: string[] }) {
    const t = useTranslations("polar");
    const [client, setClient] = useState<SnippetId>("curl");
    const fallback = "claude-sonnet-5-5"; // i18n-ignore: a model id
    const [model, setModel] = useState(fallback);
    const snippet = gatewaySnippets(bases, model).find((entry) => entry.id === client)!;
    const modelOptions = [...new Set([fallback, ...models])].map((id) => ({ value: id, label: id }));
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="min-w-0">
                <h3 className="text-sm font-medium text-foreground">{t("gatewayApi.snippets.title")}</h3>
                <p className={settingType.hint}>{t("gatewayApi.snippets.intro")}</p>
            </div>
            <div className="flex min-w-0 flex-wrap gap-2">
                <Select
                    value={client}
                    onValueChange={(value) => setClient(value as SnippetId)}
                    options={SNIPPET_IDS.map((id) => ({ value: id, label: t(`gatewayApi.snippets.clients.${id}`) }))}
                    aria-label={t("gatewayApi.snippets.client")}
                    className="h-9 min-w-0 flex-1 basis-48"
                />
                <Select
                    value={model}
                    onValueChange={setModel}
                    options={modelOptions}
                    aria-label={t("gatewayApi.snippets.model")}
                    className="h-9 min-w-0 flex-1 basis-48"
                />
            </div>
            <p className={settingType.hint}>{t(`gatewayApi.snippets.hints.${client}`)}</p>
            <CodeView value={snippet.code} language={snippet.language} label={t("gatewayApi.snippets.copy")} className="max-h-80" />
        </section>
    );
}

function AdminOptions({ initial, readOnly }: { initial: GatewaySettings; readOnly: boolean }) {
    const t = useTranslations("polar");
    const toast = useToast();
    const [cache, setCache] = useState(initial.cache);
    const [mode, setMode] = useState(initial.ollama.mode);
    const [pending, startTransition] = useTransition();
    const numberField = (key: "ttlSeconds" | "maxEntries" | "maxMegabytes" | "temperatureMax", step: number) => {
        const limits = CACHE_LIMITS[key];
        return (
            <label key={key} className={cn(settingType.body, "flex min-w-0 flex-1 basis-40 flex-col gap-1.5")}>
                <span className="truncate font-medium" title={t(`gatewayApi.admin.${key}`)}>
                    {t(`gatewayApi.admin.${key}`)}
                </span>
                <Input
                    type="number"
                    min={limits.min}
                    max={limits.max}
                    step={step}
                    value={String(cache[key])}
                    disabled={readOnly || !cache.enabled}
                    onChange={(event) => {
                        const value = Number(event.target.value);
                        if (Number.isFinite(value)) setCache((before) => ({ ...before, [key]: value }));
                    }}
                />
            </label>
        );
    };
    const save = () =>
        startTransition(async () => {
            const clamp = (key: keyof typeof CACHE_LIMITS, value: number, whole: boolean) => {
                const bounded = Math.min(CACHE_LIMITS[key].max, Math.max(CACHE_LIMITS[key].min, value));
                return whole ? Math.round(bounded) : bounded;
            };
            const result = await actions.saveGatewayOptions({
                cache: {
                    enabled: cache.enabled,
                    ttlSeconds: clamp("ttlSeconds", cache.ttlSeconds, true),
                    maxEntries: clamp("maxEntries", cache.maxEntries, true),
                    maxMegabytes: clamp("maxMegabytes", cache.maxMegabytes, true),
                    temperatureMax: clamp("temperatureMax", cache.temperatureMax, false)
                },
                ollama: { mode }
            });
            if (!result.ok) toast.show({ title: result.error });
            else {
                setCache(result.value.cache);
                setMode(result.value.ollama.mode);
                toast.show({ title: t("gatewayApi.admin.saved") });
            }
        });
    return (
        <section className="flex min-w-0 flex-col gap-3">
            <div className="min-w-0">
                <h3 className="text-sm font-medium text-foreground">{t("gatewayApi.admin.title")}</h3>
                <p className={settingType.hint}>{t("gatewayApi.admin.intro")}</p>
            </div>
            <Card>
                <CardBody className="flex min-w-0 flex-col gap-3">
                    <div className="flex min-w-0 items-start justify-between gap-3">
                        <div className="min-w-0">
                            <p className={settingType.title} id="gateway-cache-label">
                                {t("gatewayApi.admin.cache")}
                            </p>
                            <p className={settingType.hint} id="gateway-cache-hint">
                                {t("gatewayApi.admin.cacheHint")}
                            </p>
                        </div>
                        <Switch
                            checked={cache.enabled}
                            disabled={readOnly}
                            onChange={(enabled) => setCache((before) => ({ ...before, enabled }))}
                            aria-label={t("gatewayApi.admin.cache")}
                            aria-describedby="gateway-cache-hint"
                        />
                    </div>
                    <div className="flex min-w-0 flex-wrap gap-3">
                        {numberField("ttlSeconds", 1)}
                        {numberField("maxEntries", 1)}
                        {numberField("maxMegabytes", 1)}
                        {numberField("temperatureMax", 0.1)}
                    </div>
                    <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                        <span className="font-medium">{t("gatewayApi.admin.ollama")}</span>
                        <Select
                            value={mode}
                            disabled={readOnly}
                            onValueChange={(value) => setMode(value as typeof mode)}
                            options={OLLAMA_MODES.map((entry) => ({ value: entry, label: t(`gatewayApi.admin.ollamaModes.${entry}`) }))}
                        />
                        <span className={settingType.hint}>{t("gatewayApi.admin.ollamaHint")}</span>
                    </label>
                    {!readOnly ? (
                        <div className="flex justify-end">
                            <Button type="button" size="sm" disabled={pending} onClick={save}>
                                {t("gatewayApi.save")}
                            </Button>
                        </div>
                    ) : null}
                </CardBody>
            </Card>
        </section>
    );
}
