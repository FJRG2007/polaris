"use client";

/**
 * Every site and the routers on it, each with how it stands now: a machine
 * running its plan, a piece of equipment answering, a gateway servers still
 * report. Sites are added, renamed and removed here, and a router moved from
 * one to another; opening a router goes to its own screen on its own site.
 * The list paints from the last answer at once; each router's state fills in
 * on its own.
 */

import { openLockScreen } from "@/lib/router/locked-answer";
import Link from "next/link";
import * as ui from "@polaris/ui";
import * as actions from "./actions";
import * as routerActions from "../actions";
import { useEffect, useState } from "react";
import { ReadFailure } from "../read-failure";
import { limitConcurrency } from "@/lib/router/limit";
import { useConfirm } from "@/components/confirm-dialog";
import {
    AlreadyListed,
    LISTED_ROW_FOCUS,
    listedRowId,
    useRevealListed
} from "@/components/already-listed";
import { findListed } from "@/lib/list-entry";
import { siteNameKey, siteNameSchema, type Site } from "@/lib/router/sites";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useRouterSites, type RouterSites } from "./use-router-site";
import type { SiteRouter, SitesView } from "@/lib/router/sites-service";
import { Globe, MapPin, Pencil, Plus, Router, Server, Trash2, Wifi } from "lucide-react";

type Translate = ReturnType<typeof useTranslations>;

/** A gateway reported within this long is current. */
const SEEN_RECENTLY_MS = 60 * 60_000;
const NAME_PROBLEMS = ["required", "tooLong", "badText"] as const;
const siteRowId = (id: string): string => listedRowId("router-site", id);

export function SitesSection() {
    const t = useTranslations("router");
    const sites = useRouterSites();
    const [editing, setEditing] = useState<
        { mode: "create" } | { mode: "rename"; site: Site } | null
    >(null);
    const [removing, setRemoving] = useState<Site | null>(null);
    const view = sites.view;

    return (
        <div className="flex flex-col gap-4">
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                <p className="min-w-0 flex-1 text-sm text-muted-foreground">{t("sites.intro")}</p>
                <ui.Button size="sm" onClick={() => setEditing({ mode: "create" })}>
                    <Plus className="size-4" aria-hidden />
                    {t("sites.add")}
                </ui.Button>
            </div>
            <ReadFailure error={sites.error} onRetry={sites.reload} />
            {view === null ? (
                sites.error ? null : (
                    <ui.Skeleton className="h-40 w-full" />
                )
            ) : (
                view.sites.map((site) => (
                    <SiteCard
                        key={site.id}
                        site={site}
                        view={view}
                        sites={sites}
                        onRename={() => setEditing({ mode: "rename", site })}
                        onRemove={view.sites.length > 1 ? () => setRemoving(site) : null}
                    />
                ))
            )}
            {editing && view ? (
                <SiteNameDialog
                    t={t}
                    initial={editing.mode === "rename" ? editing.site : null}
                    taken={view.sites.filter(
                        (one) => editing.mode === "create" || one.id !== editing.site.id
                    )}
                    onClose={() => setEditing(null)}
                    onSaved={(next, siteId) => {
                        sites.set(next);
                        if (siteId) sites.choose(siteId);
                        setEditing(null);
                    }}
                />
            ) : null}
            {removing && view ? (
                <RemoveSiteDialog
                    t={t}
                    site={removing}
                    view={view}
                    onClose={() => setRemoving(null)}
                    onRemoved={(next) => {
                        sites.set(next);
                        setRemoving(null);
                    }}
                />
            ) : null}
        </div>
    );
}

function SiteCard({
    site,
    view,
    sites,
    onRename,
    onRemove
}: {
    site: Site;
    view: SitesView;
    sites: RouterSites;
    onRename: () => void;
    onRemove: (() => void) | null;
}) {
    const t = useTranslations("router");
    const routers = view.routers.filter((router) => router.siteId === site.id);
    return (
        <section
            id={siteRowId(site.id)}
            tabIndex={-1}
            aria-label={site.name}
            className={`flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3 ${LISTED_ROW_FOCUS}`}
        >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <h2 className="min-w-0 truncate text-sm font-semibold" title={site.name}>
                    {site.name}
                </h2>
                <ui.Badge>{t("sites.routerCount", { count: routers.length })}</ui.Badge>
                {sites.selected === site.id ? (
                    <ui.Badge variant="primary">{t("sites.chosen")}</ui.Badge>
                ) : null}
                <div className="ms-auto flex shrink-0 items-center gap-1">
                    {sites.selected !== site.id ? (
                        <ui.Button size="sm" variant="ghost" onClick={() => sites.choose(site.id)}>
                            {t("sites.choose")}
                        </ui.Button>
                    ) : null}
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("sites.rename", { name: site.name })}
                        title={t("sites.rename", { name: site.name })}
                        onClick={onRename}
                    >
                        <Pencil className="size-4" aria-hidden />
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("sites.remove", { name: site.name })}
                        aria-disabled={onRemove === null}
                        title={
                            onRemove ? t("sites.remove", { name: site.name }) : t("sites.lastSite")
                        }
                        onClick={() => onRemove?.()}
                    >
                        <Trash2 className="size-4" aria-hidden />
                    </ui.Button>
                </div>
            </div>
            {routers.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("sites.empty")}</p>
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border">
                    {routers.map((router) => (
                        <RouterRow
                            key={router.ref}
                            router={router}
                            view={view}
                            onMoved={(next) => sites.set(next)}
                            onOpen={() => sites.choose(site.id)}
                        />
                    ))}
                </ul>
            )}
        </section>
    );
}

const KIND_ICON = { host: Server, routeros: Router, unifi: Wifi, gateway: Globe } as const;

/** Where a router's own screen is. A gateway has none yet: it is offered as equipment. */
function hrefOf(router: SiteRouter): string {
    if (router.kind === "host" && router.targetId)
        return `/router/linux?host=${encodeURIComponent(router.targetId)}`;
    if (router.kind === "gateway")
        return `/router/equipment?add=${encodeURIComponent(router.address)}`;
    return router.targetId
        ? `/router/equipment?item=${encodeURIComponent(router.targetId)}`
        : "/router/equipment";
}

function RouterRow({
    router,
    view,
    onMoved,
    onOpen
}: {
    router: SiteRouter;
    view: SitesView;
    onMoved: (next: SitesView | ((current: SitesView | null) => SitesView)) => void;
    onOpen: () => void;
}) {
    const t = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const [moving, setMoving] = useState(false);
    const Icon = KIND_ICON[router.kind];

    async function move(siteId: string) {
        if (siteId === router.siteId || moving) return;
        const from = router.siteId;
        const place = (to: string) => (current: SitesView | null) => {
            const shown = current ?? view;
            return {
                ...shown,
                routers: shown.routers.map((one) =>
                    one.ref === router.ref ? { ...one, siteId: to } : one
                )
            };
        };
        // Shown on its new site at once; put back if the server says no.
        onMoved(place(siteId));
        setMoving(true);
        const answer = await actions
            .moveRouterAction({ ref: router.ref, siteId })
            .catch((): { error: string } => ({ error: t("errors.generic") }));
        setMoving(false);
        if (answer.error !== undefined) {
            onMoved(place(from));
            await confirm({ title: answer.error, alert: true });
        } else onMoved(answer);
    }

    return (
        <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="flex min-w-0 flex-1 flex-col">
                <Link
                    href={hrefOf(router)}
                    onClick={onOpen}
                    className="min-w-0 truncate text-sm font-medium hover:underline"
                    title={router.name}
                >
                    {router.name}
                </Link>
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                    {t(`sites.kinds.${router.kind}`)} -{" "}
                    <span className="font-mono">{router.address}</span>
                    {router.mac ? <span className="font-mono"> - {router.mac}</span> : null}
                </span>
            </div>
            <RouterStatus router={router} />
            {view.sites.length > 1 ? (
                <ui.Select
                    className="w-40 max-w-full"
                    aria-label={t("sites.moveTo", { name: router.name })}
                    value={router.siteId}
                    disabled={moving}
                    onValueChange={(value) => void move(value)}
                    options={view.sites.map((site) => ({ value: site.id, label: site.name }))}
                />
            ) : null}
            {confirmElement}
        </li>
    );
}

/** Status reads at once: the rest wait, so a move or a rename never queues behind every router. */
const statusReads = limitConcurrency(4);

type Standing = { tone: "success" | "warning" | "danger" | "neutral"; label: string } | null;

/** How one router stands now, read on its own so a slow one holds nothing else up. */
function RouterStatus({ router }: { router: SiteRouter }) {
    const t = useTranslations("router");
    const [standing, setStanding] = useState<Standing>(() => gatewayStanding(router, t));

    useEffect(() => {
        if (router.kind === "gateway" || !router.targetId) return;
        let live = true;
        const id = router.targetId;
        const probe = (): Promise<Standing> =>
            router.kind === "host"
                ? routerActions.readRouterAction({ hostId: id }).then((answer): Standing => {
                      if (answer.error !== undefined || answer.reading === null)
                          return { tone: "danger", label: t("sites.status.away") };
                      return answer.reading.running
                          ? { tone: "success", label: t("sites.status.routing") }
                          : { tone: "warning", label: t("sites.status.notRouting") };
                  })
                : fetch(`/api/router/equipment/${encodeURIComponent(id)}`, { cache: "no-store" })
                      .then(async (response): Promise<Standing> => {
                          const answer = (await response.json()) as { reading?: { ok: boolean } };
                          openLockScreen(response.status, answer);
                          return answer.reading?.ok
                              ? { tone: "success", label: t("sites.status.answering") }
                              : { tone: "danger", label: t("sites.status.away") };
                      });
        void statusReads(() => (live ? probe() : Promise.resolve(null)))
            .catch((): Standing => ({ tone: "danger", label: t("sites.status.away") }))
            .then((next) => live && next !== null && setStanding(next));
        return () => {
            live = false;
        };
    }, [router.kind, router.targetId, t]);

    if (standing === null) return <ui.Skeleton className="h-5 w-20" />;
    return (
        <ui.Badge variant={standing.tone} title={standing.label}>
            {standing.label}
        </ui.Badge>
    );
}

function gatewayStanding(router: SiteRouter, t: Translate): Standing {
    if (router.kind !== "gateway") return null;
    const seen = router.lastSeen ? Date.parse(router.lastSeen) : 0;
    return Date.now() - seen < SEEN_RECENTLY_MS
        ? { tone: "success", label: t("sites.status.reported", { count: router.seenBy }) }
        : { tone: "warning", label: t("sites.status.unreported") };
}

function SiteNameDialog({
    t,
    initial,
    taken,
    onClose,
    onSaved
}: {
    t: Translate;
    initial: Site | null;
    taken: readonly Site[];
    onClose: () => void;
    onSaved: (view: SitesView, siteId: string | null) => void;
}) {
    const [name, setName] = useState(initial?.name ?? "");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const { reveal, onCloseAutoFocus } = useRevealListed();
    const parsed = siteNameSchema.safeParse(name);
    const listed = parsed.success
        ? findListed(taken, parsed.data, (one) => one.name, siteNameKey)
        : null;
    const duplicate = listed !== null;
    const unchanged = initial !== null && parsed.success && parsed.data === initial.name;
    const problem =
        name.trim() === "" || duplicate
            ? null
            : parsed.success
              ? null
              : t(
                    `sites.problems.${NAME_PROBLEMS.find((code) => code === parsed.error.issues[0]?.message) ?? "badText"}`
                );
    const ready = parsed.success && !duplicate && !unchanged;

    async function save() {
        if (!ready || busy) return;
        setBusy(true);
        setError(null);
        const answer = await (
            initial
                ? actions.renameSiteAction({ id: initial.id, name })
                : actions.createSiteAction({ name })
        ).catch((): { error: string } => ({ error: t("errors.generic") }));
        setBusy(false);
        if (answer.error !== undefined) setError(answer.error);
        else if ("view" in answer) onSaved(answer.view, answer.siteId);
        else onSaved(answer, null);
    }

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent onCloseAutoFocus={onCloseAutoFocus}>
                <ui.DialogHeader>
                    <ui.DialogTitle>
                        {initial ? t("sites.renameTitle") : t("sites.addTitle")}
                    </ui.DialogTitle>
                    <ui.DialogDescription>{t("sites.addBody")}</ui.DialogDescription>
                </ui.DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-1"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void save();
                    }}
                >
                    <label htmlFor="site-name" className="text-sm font-medium">
                        {`${t("name")} *`}
                    </label>
                    <ui.Input
                        id="site-name"
                        autoFocus
                        value={name}
                        maxLength={48}
                        placeholder={t("sites.namePlaceholder")}
                        aria-invalid={problem !== null || duplicate}
                        onChange={(event) => {
                            setName(event.target.value);
                            setError(null);
                        }}
                    />
                    {listed ? (
                        <AlreadyListed
                            name={listed.name}
                            onShow={() => {
                                reveal(siteRowId(listed.id));
                                onClose();
                            }}
                        />
                    ) : problem ? (
                        <p className="text-xs text-danger">{problem}</p>
                    ) : null}
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                </form>
                <ui.DialogFooter>
                    <ui.Button variant="ghost" size="sm" onClick={onClose}>
                        {t("cancel")}
                    </ui.Button>
                    <ui.Button size="sm" aria-disabled={!ready || busy} onClick={() => void save()}>
                        {initial ? t("save") : t("sites.add")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

function RemoveSiteDialog({
    t,
    site,
    view,
    onClose,
    onRemoved
}: {
    t: Translate;
    site: Site;
    view: SitesView;
    onClose: () => void;
    onRemoved: (view: SitesView) => void;
}) {
    const others = view.sites.filter((one) => one.id !== site.id);
    const [into, setInto] = useState(others[0]?.id ?? "");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const count = view.routers.filter((router) => router.siteId === site.id).length;

    async function remove() {
        if (busy || !into) return;
        setBusy(true);
        const answer = await actions
            .removeSiteAction({ id: site.id, into })
            .catch((): { error: string } => ({ error: t("errors.generic") }));
        setBusy(false);
        if (answer.error !== undefined) setError(answer.error);
        else onRemoved(answer);
    }

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("sites.removeTitle", { name: site.name })}</ui.DialogTitle>
                    <ui.DialogDescription>{t("sites.removeBody", { count })}</ui.DialogDescription>
                </ui.DialogHeader>
                {count > 0 ? (
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className="text-sm font-medium">{t("sites.moveRoutersTo")}</span>
                        <ui.Select
                            aria-label={t("sites.moveRoutersTo")}
                            value={into}
                            onValueChange={setInto}
                            options={others.map((one) => ({ value: one.id, label: one.name }))}
                        />
                    </div>
                ) : null}
                {error ? (
                    <p role="alert" className="text-sm text-danger">
                        {error}
                    </p>
                ) : null}
                <ui.DialogFooter>
                    <ui.Button variant="ghost" size="sm" onClick={onClose}>
                        {t("cancel")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        variant="danger"
                        aria-disabled={busy}
                        onClick={() => void remove()}
                    >
                        {t("remove")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
