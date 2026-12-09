"use client";

/**
 * The model marketplace: cards from the stored catalog, filtered and paged by
 * the server. Speed and price show only what a source published; a model with
 * no figure says so instead of being graded on a guess. A model is added for
 * one scope at a time (the person, an organization, the deployment) and shows
 * in Polar's model picker for the people that scope covers.
 */

import Link from "next/link";
import { RefreshCw, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { IntegrationLogo } from "@/components/logos";
import { gradeSpeed } from "@/lib/marketplace/speed";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CardSkeleton } from "@/app/(app)/admin/region-skeletons";
import { aiProvidersHref } from "@/lib/connections/hub-href";
import {
    Badge,
    Button,
    Card,
    CardBody,
    cn,
    CopyButton,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    settingType
} from "@polaris/ui";
import type { MarketItem, PickedModel } from "@/lib/marketplace/picks";
import type { PickScope } from "@/lib/marketplace/pick-scope";
import type { BedrockListResult } from "@/app/(app)/admin/apps/[appId]/settings/_polar/marketplace/actions";
import { MARKET_HOSTS, MARKET_KINDS, MARKET_SPEEDS } from "@/lib/marketplace/search";
import {
    addPickAction,
    listPicksAction,
    removePickAction,
    searchMarketAction,
    openInChatAction
} from "@/app/(app)/polar/settings/marketplace/actions";

/** One scope the marketplace can add models for, named for the reader. */
export interface MarketScopeOption {
    id: string;
    label: string;
    scope: PickScope;
}

/** What only an administrator of the deployment does with the catalog itself. */
export interface MarketAdminActions {
    refresh: () => Promise<{ stored: number; failed: string[] }>;
    loadBedrock: () => Promise<BedrockListResult>;
    /** Whether the deployment holds a Hugging Face token, and storing one. */
    huggingFaceStatus: () => Promise<{ connected: boolean }>;
    connectHuggingFace: (input: { token: string }) => Promise<{ error?: string }>;
}

type MarketKey = Parameters<ReturnType<typeof useTranslations<"modelMarket">>>[0];

type Filters = {
    q: string;
    kind: (typeof MARKET_KINDS)[number] | null;
    host: (typeof MARKET_HOSTS)[number] | null;
    speed: (typeof MARKET_SPEEDS)[number] | null;
    openWeights: boolean;
    uncensored: boolean;
    maxPriceIn: string;
    minContext: string;
};

const EMPTY: Filters = { q: "", kind: null, host: null, speed: null, openWeights: false, uncensored: false, maxPriceIn: "", minContext: "" };

function slugOf(maker: string): string {
    return maker.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function list(wrapped: string): string[] {
    return wrapped.split(",").filter(Boolean);
}

function Chips<T extends string>({ label, options, value, onChange, render }: {
    label: string;
    options: readonly T[];
    value: T | null;
    onChange: (next: T | null) => void;
    render: (option: T) => string;
}) {
    return (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={label}>
            <span className={cn(settingType.hint, "shrink-0")}>{label}</span>
            {options.map(option => (
                <Button key={option} size="sm" variant={value === option ? "primary" : "secondary"} aria-pressed={value === option} onClick={() => onChange(value === option ? null : option)}>
                    {render(option)}
                </Button>
            ))}
        </div>
    );
}

function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange: (next: boolean) => void }) {
    return (
        <Button size="sm" variant={on ? "primary" : "secondary"} aria-pressed={on} onClick={() => onChange(!on)}>
            {label}
        </Button>
    );
}

function price(value: number | null, unknown: string): string {
    if (value === null) return unknown;
    return value === 0 ? "$0" : `$${value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;
}

const HF_TOKENS_URL = "https://huggingface.co/settings/tokens/new?ownUserPermissions=inference.serverless.write&tokenType=fineGrained";

/** Chat models Hugging Face serves through its router; the id a chat uses is `huggingface/<model>`. */
function HuggingFaceUse({ model, connected, onConnect }: { model: MarketItem; connected: boolean | null; onConnect: () => void }) {
    const t = useTranslations("modelMarket");
    if (connected === null) return null;
    return connected ? (
        <div className="flex min-w-0 items-center gap-2">
            <p className={cn(settingType.hint, "min-w-0 flex-1 truncate")} title={`huggingface/${model.modelId}`}>{t("hf.ready", { id: `huggingface/${model.modelId}` })}</p>
            <CopyButton value={`huggingface/${model.modelId}`} label={model.name} className="shrink-0" />
        </div>
    ) : (
        <div>
            <Button size="sm" variant="secondary" onClick={onConnect}>{t("hf.use")}</Button>
        </div>
    );
}

function HuggingFaceDialog({ connectHuggingFace, onClose, onConnected }: {
    connectHuggingFace: MarketAdminActions["connectHuggingFace"];
    onClose: () => void;
    onConnected: () => void;
}) {
    const t = useTranslations("modelMarket");
    const [token, setToken] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const connect = async () => {
        setBusy(true);
        setError(null);
        const result = await runAction(() => connectHuggingFace({ token }), () => setError(t("hf.failed")));
        setBusy(false);
        if (!result) return;
        if (result.error) return setError(result.error === "token" ? t("hf.tokenInvalid") : result.error);
        onConnected();
    };

    return (
        <Dialog open onOpenChange={open => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("hf.title")}</DialogTitle>
                    <DialogDescription>{t("hf.hint")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <Input type="password" autoComplete="off" value={token} onChange={event => setToken(event.target.value)} placeholder={t("hf.token")} aria-label={t("hf.token")} maxLength={512} />
                    <a className={cn(settingType.hint, "w-fit underline")} href={HF_TOKENS_URL} target="_blank" rel="noopener noreferrer">{t("hf.create")}</a>
                    {error ? <p className={cn(settingType.hint, "text-danger")} role="alert">{error}</p> : null}
                </div>
                <DialogFooter>
                    <Button variant="secondary" onClick={onClose} disabled={busy}>{t("hf.cancel")}</Button>
                    <Button onClick={() => void connect()} disabled={busy || token.trim() === ""}>{t("hf.connect")}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function ModelCard({ model, onToggle, onUse, busy, hfConnected, onConnectHf }: {
    model: MarketItem;
    onToggle: (model: MarketItem) => void;
    onUse: (model: MarketItem) => void;
    busy: boolean;
    /** Null when this screen cannot connect Hugging Face (not an administrator) or has not asked yet. */
    hfConnected: boolean | null;
    onConnectHf: () => void;
}) {
    const t = useTranslations("modelMarket");
    const grade = gradeSpeed(model.tokensPerSec);
    const modalities = [...new Set([...list(model.inputs), ...list(model.outputs)])];
    return (
        <Card>
            <CardBody className="space-y-2">
                <div className="flex items-start gap-3">
                    <IntegrationLogo slug={slugOf(model.maker)} name={model.maker || model.name} className="size-8 shrink-0" />
                    <div className="min-w-0 flex-1">
                        <p className={cn(settingType.body, "truncate font-medium")} title={model.name}>{model.name}</p>
                        <p className={cn(settingType.hint, "truncate")} title={model.maker}>{model.maker || model.source}</p>
                    </div>
                    <Badge>{t(`speed.${grade}`)}</Badge>
                </div>
                {model.description ? <p className={cn(settingType.hint, "line-clamp-2")} title={model.description}>{model.description}</p> : null}
                <dl className={cn(settingType.hint, "grid grid-cols-3 gap-2")}>
                    <div className="min-w-0">
                        <dt>{t("card.context")}</dt>
                        <dd className="truncate" title={model.contextTokens === null ? t("card.unknown") : model.contextTokens.toLocaleString()}>{model.contextTokens === null ? t("card.unknown") : model.contextTokens.toLocaleString()}</dd>
                    </div>
                    <div className="min-w-0">
                        <dt>{t("card.priceIn")}</dt>
                        <dd className="truncate" title={price(model.priceIn, t("card.unknown"))}>{price(model.priceIn, t("card.unknown"))}</dd>
                    </div>
                    <div className="min-w-0">
                        <dt>{t("card.priceOut")}</dt>
                        <dd className="truncate" title={price(model.priceOut, t("card.unknown"))}>{price(model.priceOut, t("card.unknown"))}</dd>
                    </div>
                </dl>
                {model.tokensPerSec ? (
                    <p className={settingType.hint}>
                        {t("card.tokensPerSec", { count: String(model.tokensPerSec) })}
                        {model.speedSource ? ` - ${t("card.speedFrom", { source: model.speedSource })}` : ""}
                    </p>
                ) : null}
                <div className="flex flex-wrap gap-1">
                    <Badge>{t(`kind.${model.kind}` as MarketKey)}</Badge>
                    {modalities.map(item => <Badge key={item}>{item}</Badge>)}
                    {model.openWeights ? <Badge>{t("card.openWeights")}</Badge> : null}
                    {model.uncensored ? <Badge>{t("card.uncensored")}</Badge> : null}
                    {list(model.hosts).map(host => <Badge key={host}>{t(`host.${host}` as MarketKey)}</Badge>)}
                    {model.license ? <Badge>{model.license}</Badge> : null}
                    {list(model.tags).slice(0, 4).map(tag => <Badge key={tag}>{tag}</Badge>)}
                </div>
                {model.releasedAt ? <p className={settingType.hint}>{t("card.released", { date: new Date(model.releasedAt).toLocaleDateString() })}</p> : null}
                {model.use ? (
                    <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" variant={model.added ? "secondary" : "primary"} aria-pressed={model.added} disabled={busy} onClick={() => onToggle(model)}>
                            {model.added ? t("card.remove") : t("card.add")}
                        </Button>
                        {model.use.hasKey ? (
                            <Button size="sm" variant="secondary" disabled={busy} onClick={() => onUse(model)}>{t("card.use")}</Button>
                        ) : (
                            <p className={cn(settingType.hint, "min-w-0 flex-[1_1_10rem]")}>
                                {t("card.needsKey", { provider: model.use.providerName })}{" "}
                                <Link href={aiProvidersHref(true)} className="text-foreground underline underline-offset-2">{t("card.addConnection")}</Link>
                            </p>
                        )}
                    </div>
                ) : (
                    <p className={settingType.hint}>{t("card.noChat")}</p>
                )}
                {model.source === "huggingface" && model.kind === "text" && list(model.hosts).includes("hfrouter") ? (
                    <HuggingFaceUse model={model} connected={hfConnected} onConnect={onConnectHf} />
                ) : null}
            </CardBody>
        </Card>
    );
}

export function MarketSection({ scopes, admin }: { scopes: MarketScopeOption[]; admin?: MarketAdminActions }) {
    const t = useTranslations("modelMarket");
    const router = useRouter();
    const [scopeId, setScopeId] = useState(scopes[0]?.id ?? "");
    const current = scopes.find(option => option.id === scopeId) ?? scopes[0];
    const scope = useMemo<PickScope>(() => current?.scope ?? { kind: "account" }, [current]);
    const [picked, setPicked] = useState<PickedModel[]>([]);
    const [filters, setFilters] = useState<Filters>(EMPTY);
    const [items, setItems] = useState<MarketItem[] | null>(null);
    const [next, setNext] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const ticket = useRef(0);
    const [hfConnected, setHfConnected] = useState<boolean | null>(null);
    const [hfDialog, setHfDialog] = useState(false);

    const huggingFaceStatus = admin?.huggingFaceStatus;
    useEffect(() => {
        if (!huggingFaceStatus) return;
        void runAction(() => huggingFaceStatus(), () => setHfConnected(false)).then(result => setHfConnected(result?.connected ?? false));
    }, [huggingFaceStatus]);

    const load = useCallback(async (cursor: string | null) => {
        const mine = ++ticket.current;
        setBusy(true);
        setError(null);
        const max = Number(filters.maxPriceIn);
        const ctx = Number(filters.minContext);
        const result = await runAction(() => searchMarketAction({
            q: filters.q,
            kind: filters.kind,
            host: filters.host,
            speed: filters.speed,
            openWeights: filters.openWeights ? true : null,
            uncensored: filters.uncensored ? true : null,
            maxPriceIn: filters.maxPriceIn !== "" && Number.isFinite(max) ? max : null,
            minContext: filters.minContext !== "" && Number.isFinite(ctx) ? ctx : null,
            cursor,
            scope
        }), () => setError(t("error")));
        if (mine !== ticket.current) return;
        setBusy(false);
        if (!result) return;
        setItems(previous => (cursor && previous ? [...previous, ...result.items] : result.items));
        setNext(result.nextCursor);
    }, [filters, scope, t]);

    const loadPicked = useCallback(async () => {
        const rows = await runAction(() => listPicksAction({ scope }), () => setError(t("error")));
        if (rows) setPicked(rows);
    }, [scope, t]);
    useEffect(() => void loadPicked(), [loadPicked]);

    // The card flips at once and goes back if the server refuses.
    const toggle = async (model: MarketItem) => {
        const next = !model.added;
        const flip = (added: boolean) => setItems(previous => previous?.map(item => (item.id === model.id ? { ...item, added } : item)) ?? previous);
        flip(next);
        setError(null);
        const done = await runAction(
            () => (next ? addPickAction({ scope, entryId: model.id }) : removePickAction({ scope, entryId: model.id })).then(() => true),
            () => setError(t("pickError"))
        );
        if (done) void loadPicked();
        else flip(!next);
    };

    const removePicked = async (entry: PickedModel) => {
        const before = picked;
        setPicked(previous => previous.filter(item => item.entryId !== entry.entryId));
        setItems(previous => previous?.map(item => (item.id === entry.entryId ? { ...item, added: false } : item)) ?? previous);
        const done = await runAction(() => removePickAction({ scope, entryId: entry.entryId }).then(() => true), () => setError(t("pickError")));
        if (!done) {
            setPicked(before);
            void load(null);
        }
    };

    const openInChat = async (model: MarketItem) => {
        setBusy(true);
        const result = await runAction(() => openInChatAction({ entryId: model.id }), () => setError(t("pickError")));
        setBusy(false);
        if (result) router.push(result.href);
    };

    // Typing waits a beat; every other filter applies at once.
    useEffect(() => {
        const timer = setTimeout(() => void load(null), filters.q ? 300 : 0);
        return () => clearTimeout(timer);
    }, [load, filters.q]);

    const set = (patch: Partial<Filters>) => setFilters(previous => ({ ...previous, ...patch }));

    const refresh = async () => {
        setNote(null);
        setBusy(true);
        const result = admin ? await runAction(() => admin.refresh(), () => setError(t("error"))) : null;
        setBusy(false);
        if (!result) return;
        setNote(result.failed.length > 0 ? t("refreshFailed", { sources: result.failed.join(", ") }) : t("refreshed", { count: String(result.stored) }));
        void load(null);
    };

    const loadBedrock = async () => {
        setNote(null);
        setBusy(true);
        const result = admin ? await runAction(() => admin.loadBedrock(), () => setError(t("error"))) : null;
        setBusy(false);
        if (!result) return;
        setNote(result.ok ? t("targets.bedrockLoaded", { count: String(result.models) }) : t(`targets.${result.reason}`));
        if (result.ok) void load(null);
    };

    return (
        <section className="space-y-3">
            <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-[1_1_16rem] space-y-1">
                    <h2 className={cn(settingType.body, "font-medium")}>{t("title")}</h2>
                    <p className={settingType.hint}>{t("hint")}</p>
                </div>
                {admin ? (
                    <Button variant="secondary" size="sm" onClick={() => void refresh()} disabled={busy}>
                        <RefreshCw className={cn("size-4 shrink-0", busy && "animate-spin")} />
                        {t("refresh")}
                    </Button>
                ) : null}
            </div>

            {scopes.length > 1 ? (
                <Chips label={t("scope.title")} options={scopes.map(option => option.id)} value={current?.id ?? null} onChange={next => setScopeId(next ?? scopes[0]?.id ?? "")} render={id => scopes.find(option => option.id === id)?.label ?? id} />
            ) : null}
            {current ? <p className={settingType.hint}>{t(`scope.hint.${current.scope.kind}`)}</p> : null}

            {picked.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("picked.title")}>
                    <span className={cn(settingType.hint, "shrink-0")}>{t("picked.title")}</span>
                    {picked.map(entry => (
                        <Badge key={entry.entryId} className="max-w-full gap-1">
                            <span className="min-w-0 truncate" title={`${entry.name} - ${entry.providerName}`}>{entry.name}</span>
                            <button type="button" className="shrink-0" aria-label={t("picked.remove", { name: entry.name })} onClick={() => void removePicked(entry)}>
                                <X className="size-3" />
                            </button>
                        </Badge>
                    ))}
                </div>
            ) : null}

            {admin ? <Card>
                <CardBody className="space-y-2">
                    <p className={cn(settingType.body, "font-medium")}>{t("targets.title")}</p>
                    <p className={settingType.hint}>{t("targets.bedrock")}</p>
                    <div>
                        <Button size="sm" variant="secondary" onClick={() => void loadBedrock()} disabled={busy}>{t("targets.bedrockLoad")}</Button>
                    </div>
                    <p className={settingType.hint}>{t("targets.huggingface")}</p>
                    <p className={settingType.hint}>{t("targets.vps")}</p>
                    <p className={settingType.hint}>{t("targets.agentcore")}</p>
                </CardBody>
            </Card> : null}

            {note ? <p className={settingType.hint} role="status">{note}</p> : null}

            <div className="space-y-2">
                <Input value={filters.q} onChange={event => set({ q: event.target.value })} placeholder={t("search")} aria-label={t("search")} maxLength={100} />
                <Chips label={t("filter.kind")} options={MARKET_KINDS} value={filters.kind} onChange={kind => set({ kind })} render={option => t(`kind.${option}`)} />
                <Chips label={t("filter.host")} options={MARKET_HOSTS} value={filters.host} onChange={host => set({ host })} render={option => t(`host.${option}`)} />
                <Chips label={t("filter.speed")} options={MARKET_SPEEDS} value={filters.speed} onChange={speed => set({ speed })} render={option => t(`speed.${option}`)} />
                <div className="flex flex-wrap items-center gap-2">
                    <Toggle label={t("filter.openWeights")} on={filters.openWeights} onChange={openWeights => set({ openWeights })} />
                    <Toggle label={t("filter.uncensored")} on={filters.uncensored} onChange={uncensored => set({ uncensored })} />
                    <Input className="w-48" type="number" min={0} value={filters.maxPriceIn} onChange={event => set({ maxPriceIn: event.target.value })} placeholder={t("filter.maxPrice")} aria-label={t("filter.maxPrice")} />
                    <Input className="w-48" type="number" min={0} value={filters.minContext} onChange={event => set({ minContext: event.target.value })} placeholder={t("filter.minContext")} aria-label={t("filter.minContext")} />
                </div>
            </div>

            {error ? <p className={cn(settingType.hint, "text-danger")} role="alert">{error}</p> : null}

            {items === null ? (
                <CardSkeleton lines={3} />
            ) : items.length === 0 ? (
                <p className={settingType.hint}>{t("empty")}</p>
            ) : (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {items.map(model => <ModelCard key={model.id} model={model} busy={busy} onToggle={model => void toggle(model)} onUse={model => void openInChat(model)} hfConnected={hfConnected} onConnectHf={() => setHfDialog(true)} />)}
                </div>
            )}

            {next ? (
                <div>
                    <Button variant="secondary" size="sm" onClick={() => void load(next)} disabled={busy}>{t("loadMore")}</Button>
                </div>
            ) : null}
            {hfDialog && admin ? (
                <HuggingFaceDialog
                    connectHuggingFace={admin.connectHuggingFace}
                    onClose={() => setHfDialog(false)}
                    onConnected={() => {
                        setHfDialog(false);
                        setHfConnected(true);
                    }}
                />
            ) : null}
        </section>
    );
}
