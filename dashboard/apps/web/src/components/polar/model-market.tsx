"use client";

/**
 * The model marketplace page: the stored catalog, filtered and paged by the
 * server, as one sortable, virtualized table. A row opens the model drawer,
 * with every action the model has and its per-provider prices and the
 * router's measured success and latency. A model is added for one scope at a
 * time (the person, an organization, the deployment) and shows in Polar's
 * model picker for the people that scope covers.
 *
 * It is also the one place models are found to run locally: open-weight
 * models with their fit and speed on the picked computer or server, the
 * Hub's builds, and the hand-picked models for that place, all downloaded
 * from here. Local models manages what is already installed.
 */

import { RefreshCw, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ModelCard } from "@/components/polar/model-market-card";
import { RowActionButtons, SpeedCell, useRowInstalls } from "@/components/polar/model-market-row";
import { rowActions } from "@/lib/marketplace/row-action";
import { LocalPicks } from "@/components/polar/model-market-picks";
import { ModelCatalog, useCatalogView } from "@/components/model-catalog/model-catalog";
import { ModelTable } from "@/components/polar/model-market-table";
import { ModelDrawer } from "@/components/polar/model-market-drawer";
import type { MarketSort } from "@/lib/marketplace/search";
import { ScopePicker, type ScopeChoice } from "@/components/polar/model-market-scope";
import { EMPTY_FILTERS, placeFilters, placeOf, type Filters } from "@/components/polar/model-market-filters";
import { filtersFromAddress, orderFromAddress } from "@/lib/marketplace/address";
import { PLACE_ORDERS, type PlaceOrder } from "@/lib/marketplace/place-order";
import { HubResults } from "@/components/polar/model-market-hub";
import { DownloadDialog } from "@/components/polar/model-market-download";
import { FactsTargetPicker, useMarketFacts } from "@/components/polar/model-market-facts";
import { downloadable, localRepoOf, repoKey } from "@/components/polar/model-market-card";
import {
    Badge,
    Button,
    Card,
    CardBody,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    settingType
} from "@polaris/ui";
import type { PlacedFacets } from "@/lib/marketplace/facets";
import type { MarketItem, PickedModel } from "@/lib/marketplace/picks";
import type { PickScope } from "@/lib/marketplace/pick-scope";
import type { BedrockListResult } from "@/app/(app)/admin/apps/[appId]/settings/_polar/marketplace/actions";
import {
    addPickAction,
    listPicksAction,
    marketFacetsAction,
    openInChatAction,
    removePickAction,
    searchMarketAction
} from "@/app/(app)/polar/settings/marketplace/actions";

/** The first page of each recent question, kept for the tab so a return draws at once. */
const PAGE_KEY = "polaris.market.page";
const PAGES_KEPT = 8;

interface KeptPage {
    key: string;
    items: MarketItem[];
    next: string | null;
}

function readPages(): KeptPage[] {
    try {
        const kept = JSON.parse(window.sessionStorage.getItem(PAGE_KEY) ?? "[]") as unknown;
        return Array.isArray(kept) ? (kept as KeptPage[]) : [];
    } catch {
        return [];
    }
}

function readPage(key: string): KeptPage | null {
    return readPages().find((page) => page?.key === key) ?? null;
}

function keepPage(page: KeptPage): void {
    try {
        const others = readPages().filter((entry) => entry?.key !== page.key);
        window.sessionStorage.setItem(
            PAGE_KEY,
            JSON.stringify([page, ...others].slice(0, PAGES_KEPT))
        );
    } catch {
        // Storage full or blocked: the next visit asks again.
    }
}

/** The order picked for the list of what can be installed, kept in this browser per person. */
const ORDER_KEY = "polaris.market.order";
type KeptOrder = PlaceOrder | "newest";

function readOrder(viewerId: string): KeptOrder | null {
    try {
        const raw = window.localStorage.getItem(`${ORDER_KEY}:${viewerId}`);
        return raw === "newest" ? raw : (PLACE_ORDERS.find((order) => order === raw) ?? null);
    } catch {
        return null;
    }
}

/** Who the page can add models for: a person, a person and their organizations, the deployment. */
export type MarketScopes = "account" | "account-and-orgs" | "instance";

/** What only an administrator of the deployment does with the catalog itself. */
export interface MarketAdminActions {
    refresh: () => Promise<{ stored: number; failed: string[] }>;
    loadBedrock: () => Promise<BedrockListResult>;
    /** Whether the deployment holds a Hugging Face token, and storing one. */
    huggingFaceStatus: () => Promise<{ connected: boolean }>;
    connectHuggingFace: (input: { token: string }) => Promise<{ error?: string }>;
}

const HF_TOKENS_URL =
    "https://huggingface.co/settings/tokens/new?ownUserPermissions=inference.serverless.write&tokenType=fineGrained";

function HuggingFaceDialog({
    connectHuggingFace,
    onClose,
    onConnected
}: {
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
        const result = await runAction(
            () => connectHuggingFace({ token }),
            () => setError(t("hf.failed"))
        );
        setBusy(false);
        if (!result) return;
        if (result.error)
            return setError(result.error === "token" ? t("hf.tokenInvalid") : result.error);
        onConnected();
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("hf.title")}</DialogTitle>
                    <DialogDescription>{t("hf.hint")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <Input
                        type="password"
                        autoComplete="off"
                        value={token}
                        onChange={(event) => setToken(event.target.value)}
                        placeholder={t("hf.token")}
                        aria-label={t("hf.token")}
                        maxLength={512}
                    />
                    <a
                        className={cn(settingType.hint, "w-fit underline")}
                        href={HF_TOKENS_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        {t("hf.create")}
                    </a>
                    {error ? (
                        <p className={cn(settingType.hint, "text-danger")} role="alert">
                            {error}
                        </p>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button variant="secondary" onClick={onClose} disabled={busy}>
                        {t("hf.cancel")}
                    </Button>
                    <Button onClick={() => void connect()} disabled={busy || token.trim() === ""}>
                        {t("hf.connect")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function MarketSection({
    scopes,
    admin,
    viewerId = ""
}: {
    /** Whose choice of order is remembered on this device. */
    viewerId?: string;
    scopes: MarketScopes;
    admin?: MarketAdminActions;
}) {
    const t = useTranslations("modelMarket");
    const router = useRouter();
    const [choice, setChoice] = useState<ScopeChoice>(() => ({
        scope: scopes === "instance" ? { kind: "instance" } : { kind: "account" },
        label: t("scope.account")
    }));
    const scope: PickScope = choice.scope;
    const [picked, setPicked] = useState<PickedModel[]>([]);
    const address = useSearchParams();
    // A link from elsewhere (Local models' "Find models") opens the list narrowed.
    const [filters, setFilters] = useState<Filters>(() => {
        const asked = {
            ...filtersFromAddress(address),
            // A link ordered by a machine is about what can be installed on it.
            ...(orderFromAddress(address) ? placeFilters("install") : {})
        };
        // Opens on what the person can use now, unless a link asked for
        // something else or it is the deployment's own list.
        const ready = scopes !== "instance" && Object.keys(asked).length === 0;
        return { ...EMPTY_FILTERS, ready, ...asked };
    });
    const [downloading, setDownloading] = useState<{ repo: string; name: string } | null>(null);
    const [installed, setInstalled] = useState<ReadonlySet<string>>(new Set());
    // Whether this person has anywhere to download to; offered until the server says no.
    const [canDownload, setCanDownload] = useState(true);
    const [facets, setFacets] = useState<PlacedFacets | null>(null);
    const [items, setItems] = useState<MarketItem[] | null>(null);
    const [next, setNext] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [more, setMore] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const generation = useRef(0);
    // Whether the person has narrowed the list themselves.
    const touched = useRef(false);
    const [hfConnected, setHfConnected] = useState<boolean | null>(null);
    const [hfDialog, setHfDialog] = useState(false);
    const [sort, setSort] = useState<MarketSort | null>(null);
    // Null until chosen: the list of what can be installed then opens on Best.
    const [chosen, setChosen] = useState<KeptOrder | null>(() => orderFromAddress(address));
    useEffect(() => {
        setChosen((current) => current ?? readOrder(viewerId));
    }, [viewerId]);
    const [runsWellCount, setRunsWellCount] = useState<number | null>(null);
    const [view, setView] = useCatalogView();
    // The list on screen came from the tab's copy and is being checked again.
    const [fromKept, setFromKept] = useState(false);
    const [opened, setOpened] = useState<MarketItem | null>(null);

    const huggingFaceStatus = admin?.huggingFaceStatus;
    useEffect(() => {
        if (!huggingFaceStatus) return;
        void runAction(
            () => huggingFaceStatus(),
            () => setHfConnected(false)
        ).then((result) => setHfConnected(result?.connected ?? false));
    }, [huggingFaceStatus]);

    // What is already downloaded somewhere this person may use; the list works without it.
    const readInstalled = useCallback(() => {
        void fetch("/api/polar/marketplace/local?installed=1", { cache: "no-store" })
            .then(async (response) =>
                response.ok
                    ? ((await response.json()) as { repos?: string[]; canDownload?: boolean })
                    : null
            )
            .then((data) => {
                if (data?.repos) setInstalled(new Set(data.repos));
                if (typeof data?.canDownload === "boolean") setCanDownload(data.canDownload);
            })
            .catch(() => undefined);
    }, []);
    useEffect(() => readInstalled(), [readInstalled]);

    // Facts and fit of the open-weight models on screen, for the picked place.
    const isLocal = useCallback(
        (model: MarketItem) => canDownload && downloadable(model),
        [canDownload]
    );
    const local = useMarketFacts(items, isLocal);

    const installing = placeOf(filters) === "install";
    const measured = canDownload && local.target?.measured ? local.target : null;
    // Only the list of what can be installed is ordered by a machine.
    const order: PlaceOrder | null =
        installing && measured && !sort && chosen !== "newest" ? (chosen ?? "best") : null;
    const placeKind = installing ? measured?.kind : undefined;
    const placeId = installing ? measured?.id : undefined;
    // Not yet known whether there is a machine: asking now would show one order, then another.
    const waiting =
        installing && canDownload && !sort && chosen !== "newest" && local.targets === null;

    const remember = useCallback(
        (next: KeptOrder) => {
            setChosen(next);
            try {
                window.localStorage.setItem(`${ORDER_KEY}:${viewerId}`, next);
            } catch {
                // Kept for this visit only.
            }
        },
        [viewerId]
    );
    const onSort = (next: MarketSort | null) => {
        setSort(next);
        if (!next && installing) remember("newest");
    };
    const onOrder = (next: PlaceOrder | null) => {
        touched.current = true;
        setSort(null);
        remember(next ?? "newest");
        if (next && !installing)
            setFilters((previous) => ({ ...previous, ...placeFilters("install") }));
    };

    const installError = useCallback((message: string) => setError(message), []);
    const installs = useRowInstalls(readInstalled, installError);

    // The counts in the filter menus; the page works without them.
    useEffect(() => {
        void marketFacetsAction().then(
            (read) => {
                setFacets(read);
                // Nobody without a provider is met by an empty list.
                if (read?.ready?.total === 0 && !touched.current)
                    setFilters((previous) => ({ ...previous, ready: false }));
            },
            () => undefined
        );
    }, []);

    const query = useCallback(
        (cursor: string | null) => ({
            q: filters.q,
            kind: filters.kind.length > 0 ? filters.kind : null,
            host: filters.host.length > 0 ? filters.host : null,
            runsOn: filters.runsOn.length > 0 ? filters.runsOn : null,
            size: filters.size.length > 0 ? filters.size : null,
            speed: filters.speed.length > 0 ? filters.speed : null,
            license: filters.license.length > 0 ? filters.license : null,
            capability: filters.capability.length > 0 ? filters.capability : null,
            maker: filters.maker.length > 0 ? filters.maker : null,
            free: filters.free ? true : null,
            openWeights: filters.openWeights ? true : null,
            uncensored: filters.uncensored ? true : null,
            ready: filters.ready ? true : null,
            maxPriceIn: filters.maxPriceIn,
            minContext: filters.minContext,
            sort,
            cursor,
            scope,
            place: placeKind && placeId ? { kind: placeKind, id: placeId } : null,
            order,
            runsWell: filters.runsWell ? true : null
        }),
        [filters, scope, sort, order, placeKind, placeId]
    );

    /** The first page of a new question; whatever was asking before is dropped. */
    const load = useCallback(async () => {
        const mine = ++generation.current;
        const input = query(null);
        const key = JSON.stringify(input);
        const kept = readPage(key);
        if (kept) {
            setItems(kept.items);
            setNext(kept.next);
        }
        setFromKept(kept !== null);
        setLoading(true);
        setMore(false);
        setError(null);
        const result = await runAction(
            () => searchMarketAction(input),
            () => setError(t("error"))
        );
        if (mine !== generation.current) return;
        setLoading(false);
        setFromKept(false);
        if (!result) return;
        setItems(result.items);
        setNext(result.nextCursor);
        setRunsWellCount(result.runsWell);
        keepPage({ key, items: result.items, next: result.nextCursor });
    }, [query, t]);

    /** The page after the last one drawn, appended unless the question changed meanwhile. */
    const loadMore = useCallback(async () => {
        if (!next || more || loading) return;
        const mine = generation.current;
        setMore(true);
        const result = await runAction(
            () => searchMarketAction(query(next)),
            () => setError(t("error"))
        );
        if (mine !== generation.current) return;
        setMore(false);
        if (!result) return;
        setItems((previous) => [...(previous ?? []), ...result.items]);
        setNext(result.nextCursor);
    }, [next, more, loading, query, t]);

    const loadPicked = useCallback(async () => {
        const rows = await runAction(
            () => listPicksAction({ scope }),
            () => setError(t("error"))
        );
        if (rows) setPicked(rows);
    }, [scope, t]);
    useEffect(() => void loadPicked(), [loadPicked]);

    // Typing waits a beat; every other filter applies at once.
    useEffect(() => {
        if (waiting) return;
        const timer = setTimeout(() => void load(), filters.q ? 300 : 0);
        return () => clearTimeout(timer);
    }, [load, filters.q, waiting]);

    // The row flips at once and goes back if the server refuses.
    const toggle = async (model: MarketItem) => {
        const adding = !model.added;
        const flip = (added: boolean) =>
            setItems(
                (previous) =>
                    previous?.map((item) => (item.id === model.id ? { ...item, added } : item)) ??
                    previous
            );
        flip(adding);
        setError(null);
        const done = await runAction(
            () =>
                (adding
                    ? addPickAction({ scope, entryId: model.id })
                    : removePickAction({ scope, entryId: model.id })
                ).then(() => true),
            () => setError(t("pickError"))
        );
        if (done) void loadPicked();
        else flip(!adding);
    };

    const removePicked = async (entry: PickedModel) => {
        const before = picked;
        setPicked((previous) => previous.filter((item) => item.entryId !== entry.entryId));
        setItems(
            (previous) =>
                previous?.map((item) =>
                    item.id === entry.entryId ? { ...item, added: false } : item
                ) ?? previous
        );
        const done = await runAction(
            () => removePickAction({ scope, entryId: entry.entryId }).then(() => true),
            () => setError(t("pickError"))
        );
        if (!done) {
            setPicked(before);
            void load();
        }
    };

    const openInChat = async (model: Pick<MarketItem, "id">) => {
        setBusy(true);
        const result = await runAction(
            () => openInChatAction({ entryId: model.id }),
            () => setError(t("pickError"))
        );
        setBusy(false);
        if (result) router.push(result.href);
    };

    const refresh = async () => {
        setNote(null);
        setBusy(true);
        const result = admin
            ? await runAction(
                  () => admin.refresh(),
                  () => setError(t("error"))
              )
            : null;
        setBusy(false);
        if (!result) return;
        setNote(
            result.failed.length > 0
                ? t("refreshFailed", { sources: result.failed.join(", ") })
                : t("refreshed", { count: String(result.stored) })
        );
        void load();
    };

    const loadBedrock = async () => {
        setNote(null);
        setBusy(true);
        const result = admin
            ? await runAction(
                  () => admin.loadBedrock(),
                  () => setError(t("error"))
              )
            : null;
        setBusy(false);
        if (!result) return;
        setNote(
            result.ok
                ? t("targets.bedrockLoaded", { count: String(result.models) })
                : t(`targets.${result.reason}`)
        );
        if (result.ok) void load();
    };

    const patch = (change: Partial<Filters>) => {
        touched.current = true;
        setFilters((previous) => ({ ...previous, ...change }));
    };

    // The drawer follows the row it opened, so adding or removing shows at once.
    const openedModel = opened ? (items?.find((item) => item.id === opened.id) ?? opened) : null;

    /** A model's actions, the same on a card and on a table row. */
    const rowActionsOf = (model: MarketItem) => {
        const repo = localRepoOf(model);
        const facts = isLocal(model) ? local.factsFor(model) : undefined;
        const target = facts?.target;
        const started = installs.stateOf(repo);
        const actions = rowActions({
            localRepo: repo,
            kind: model.kind,
            canDownload,
            installed: installed.has(repoKey(model)) || started?.phase === "done",
            installing:
                started &&
                (started.phase === "starting" || started.phase === "running")
                    ? { percent: started.percent }
                    : null,
            target:
                target?.kind && target.id
                    ? {
                          kind: target.kind,
                          id: target.id,
                          reason: target.reason ?? null
                      }
                    : null,
            pending: !facts || (!facts.facts && !facts.refusal),
            fit: facts?.fit ?? null,
            online: model.online
        });
        const openDialog = () =>
            repo ? setDownloading({ repo, name: model.name }) : undefined;
        return (
            <>
                <RowActionButtons
                    model={model}
                    actions={actions}
                    busy={busy}
                    onInstall={() => {
                        if (repo && actions.local?.kind === "install")
                            void installs.install(
                                repo,
                                actions.local.target,
                                actions.local.quant
                            );
                    }}
                    onOpenInstalled={() =>
                        repo
                            ? void installs.openInstalled(repo, openDialog)
                            : undefined
                    }
                    onUse={(entryId) => void openInChat({ id: entryId })}
                />
                {model.use ? (
                    <Button
                        size="xs"
                        variant="ghost"
                        aria-pressed={model.added}
                        disabled={busy}
                        title={t(model.added ? "row.removeTitle" : "row.addTitle")}
                        onClick={() => void toggle(model)}
                    >
                        {model.added ? t("card.remove") : t("card.add")}
                    </Button>
                ) : null}
            </>
        );
    };

    const speedOf = (model: MarketItem) =>
        isLocal(model) ? (
            <SpeedCell model={model} local={local.factsFor(model)} figureFirst={order !== null} />
        ) : null;

    const machine = local.target ? local.placeName(local.target) : null;
    const placeOrder = {
        value: order,
        machine,
        blocked: measured
            ? null
            : local.target && canDownload
              ? ("unmeasured" as const)
              : ("no-place" as const),
        onChange: onOrder
    };

    const renderCard = (model: MarketItem) => (
        <ModelCard
            model={model}
            busy={busy}
            onToggle={(model) => void toggle(model)}
            onUse={(model) => void openInChat(model)}
            hfConnected={hfConnected}
            onConnectHf={() => {
                // One dialog at a time: the drawer gives way to the one it opened.
                setOpened(null);
                setHfDialog(true);
            }}
            installed={installed.has(repoKey(model))}
            local={isLocal(model) ? local.factsFor(model) : undefined}
            onDownload={
                canDownload
                    ? (model) => {
                          setOpened(null);
                          setDownloading({
                              repo: localRepoOf(model) ?? model.modelId,
                              name: model.name
                          });
                      }
                    : undefined
            }
        />
    );

    return (
        <section className="space-y-3" data-wide="">
            <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-[1_1_16rem] space-y-1">
                    <h2 className={cn(settingType.body, "font-medium")}>{t("title")}</h2>
                    <p className={settingType.hint}>{t("hint")}</p>
                </div>
                {admin ? (
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void refresh()}
                        disabled={busy}
                    >
                        <RefreshCw className={cn("size-4 shrink-0", busy && "animate-spin")} />
                        {t("refresh")}
                    </Button>
                ) : null}
            </div>

            {scopes === "account-and-orgs" ? (
                <ScopePicker choice={choice} onChoose={setChoice} />
            ) : null}
            {/* Above the strip the catalog's search draws over the page's padding. */}
            <p className={cn(settingType.hint, "relative z-20")}>{t(`scope.hint.${scope.kind}`)}</p>

            {picked.length > 0 ? (
                <div
                    className="relative z-20 flex flex-wrap items-center gap-2"
                    role="group"
                    aria-label={t("picked.title")}
                >
                    <span className={cn(settingType.hint, "shrink-0")}>{t("picked.title")}</span>
                    {picked.map((entry) => (
                        <Badge key={entry.entryId} className="max-w-full gap-1">
                            <span
                                className="min-w-0 truncate"
                                title={`${entry.name} - ${entry.providerName}`}
                            >
                                {entry.name}
                            </span>
                            <button
                                type="button"
                                className="shrink-0"
                                aria-label={t("picked.remove", { name: entry.name })}
                                onClick={() => void removePicked(entry)}
                            >
                                <X className="size-3" />
                            </button>
                        </Badge>
                    ))}
                </div>
            ) : null}

            {admin ? (
                <Card>
                    <CardBody className="space-y-2">
                        <p className={cn(settingType.body, "font-medium")}>{t("targets.title")}</p>
                        <p className={settingType.hint}>{t("targets.bedrock")}</p>
                        <div>
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => void loadBedrock()}
                                disabled={busy}
                            >
                                {t("targets.bedrockLoad")}
                            </Button>
                        </div>
                        <p className={settingType.hint}>{t("targets.huggingface")}</p>
                        <p className={settingType.hint}>{t("targets.vps")}</p>
                        <p className={settingType.hint}>{t("targets.agentcore")}</p>
                    </CardBody>
                </Card>
            ) : null}

            {note ? (
                <p className={cn(settingType.hint, "relative z-20")} role="status">
                    {note}
                </p>
            ) : null}

            <ModelCatalog
                filters={filters}
                facets={facets}
                onFilters={patch}
                sort={sort}
                onSort={onSort}
                placeOrder={placeOrder}
                runsWell={
                    installing && measured && machine
                        ? { machine, count: runsWellCount }
                        : null
                }
                view={view}
                onView={setView}
                items={items}
                hasMore={next !== null}
                loadingMore={more}
                dimmed={loading && !fromKept && items !== null}
                onMore={() => void loadMore()}
                onOpen={setOpened}
                renderSpeed={speedOf}
                renderActions={rowActionsOf}
                empty={items !== null && items.length === 0 && !loading}
                failed={items === null && error !== null}
                notice={
                    <>
                    {error ? (
                        <div className="flex flex-wrap items-center gap-2" role="alert">
                            <p className={cn(settingType.hint, "min-w-0 text-danger")}>{error}</p>
                            <Button size="xs" variant="secondary" onClick={() => void load()}>
                                {t("retry")}
                            </Button>
                        </div>
                    ) : null}

                    {items && local.targets && items.some(isLocal) ? (
                        <FactsTargetPicker
                            targets={local.targets}
                            value={local.targetKey}
                            onChange={local.pickTarget}
                            placeName={local.placeName}
                        />
                    ) : null}
                    {order && machine ? (
                        <p className={settingType.hint} role="status">
                            {t("order.shown", { machine })}
                        </p>
                    ) : null}
                    </>
                }
                table={
                    <ModelTable
                        items={items}
                        sort={sort}
                        onSort={onSort}
                        placeOrder={installing && measured ? placeOrder : null}
                        hasMore={next !== null}
                        loading={more}
                        dimmed={loading && !fromKept && items !== null}
                        onMore={() => void loadMore()}
                        onOpen={setOpened}
                        renderSpeed={speedOf}
                        renderActions={rowActionsOf}
                    />
                }
            />

            {openedModel ? (
                <ModelDrawer
                    model={openedModel}
                    onClose={() => setOpened(null)}
                    card={renderCard(openedModel)}
                />
            ) : null}

            {filters.runsOn.some((place) => place !== "cloud") ? (
                <LocalPicks targetKey={local.targetKey} targets={local.targets} />
            ) : null}

            {filters.runsOn.some((place) => place !== "cloud") ? (
                <HubResults
                    query={filters.q}
                    onDownload={(repo, name) => setDownloading({ repo, name })}
                />
            ) : null}

            {downloading ? (
                <DownloadDialog
                    repoId={downloading.repo}
                    name={downloading.name}
                    initialTarget={local.targetKey}
                    onTargetChange={local.pickTarget}
                    onClose={() => {
                        setDownloading(null);
                        readInstalled();
                    }}
                    onSearchBuilds={(name) => {
                        setDownloading(null);
                        setFilters((previous) => ({
                            ...previous,
                            ...placeFilters("install"),
                            q: name
                        }));
                    }}
                />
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
