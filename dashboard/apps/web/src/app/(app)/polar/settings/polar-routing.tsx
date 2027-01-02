"use client";

/**
 * Two pages of Polar's settings over the same routing: Fallbacks (what a
 * failing call falls back to) and Coding tools (which model a coding tool
 * lands on, and how to point one here). What each key spent is the Usage page
 * (`polar-usage.tsx`).
 *
 * A person who set nothing follows the deployment's routing, shown read-only
 * with a way to start from it. The last routing seen is drawn at once from the
 * tab and replaced by the server's.
 */

import Link from "next/link";
import { EditorsCard } from "./polar-editors";
import { useEffect, useState } from "react";
import { useAppUrl } from "@/components/app-url";
import { apiRoot } from "@/lib/api-addresses";
import { gatewayBases } from "@/lib/polar/gateway/snippets";
import { activeProfileOf, profilesOf, type PolarRouting, type ProfileOp } from "@/lib/polar/routing";
import type { RouteScoreRow } from "@/lib/polar/routing-scores";
import { ProfilesEditor, RouteScores, SessionRoutingSettings } from "@/components/polar/routing-profiles";
import { useConfirm } from "@/components/confirm-dialog";
import { useSettingsModels } from "@/components/polar/settings-models";
import { Button, cn, CopyButton, settingType, Skeleton, useToast } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CodingToolsEditor, FallbackEditor } from "@/components/polar/routing-editor";
import type { RoutingScreen } from "@/lib/polar/routing-screen";
import {
    applyProfileOpAction,
    loadRouteScoresAction,
    loadRoutingAction,
    resetRoutingAction,
    saveRoutingAction
} from "./routing-actions";

const CACHE_KEY = "polar.routingScreen";

function readCache(): RoutingScreen | null {
    try {
        const raw = window.sessionStorage.getItem(CACHE_KEY);
        return raw ? (JSON.parse(raw) as RoutingScreen) : null;
    } catch {
        return null;
    }
}

function writeCache(screen: RoutingScreen) {
    try {
        window.sessionStorage.setItem(CACHE_KEY, JSON.stringify(screen));
    } catch {
        // Not cached; the next visit reads it again.
    }
}

export function PolarRoutingSettings({
    part,
    apiHost = null
}: {
    part: "fallbacks" | "tools";
    /** The API's own hostname as a base URL, when it has a working one. */
    apiHost?: string | null;
}) {
    const t = useTranslations("polar");
    const toast = useToast();
    const { answer } = useSettingsModels();
    const providers = answer?.providers ?? null;
    const [confirm, confirmElement] = useConfirm();
    const [screen, setScreen] = useState<RoutingScreen | null>(null);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const cached = readCache();
        if (cached) setScreen(cached);
        let live = true;
        void loadRoutingAction()
            .then((result) => {
                if (!live) return;
                if (result.screen) {
                    setScreen(result.screen);
                    setFailed(false);
                    writeCache(result.screen);
                } else setFailed(true);
            })
            .catch(() => (live ? setFailed(true) : undefined));
        return () => {
            live = false;
        };
    }, [attempt]);

    const commit = (own: PolarRouting | null, save: () => Promise<{ error?: string }>) => {
        if (!screen) return;
        const before = screen;
        const next = { ...screen, own };
        // Shown at once, put back if the server did not keep it.
        setScreen(next);
        void save()
            .catch(() => ({ error: t("routing.errors.failed") }))
            .then((result) => {
                if (result.error) {
                    setScreen(before);
                    toast.show({ title: result.error });
                    return;
                }
                writeCache(next);
            });
    };
    const save = (routing: PolarRouting) => commit(routing, () => saveRoutingAction(routing));
    // The profile whose list and strategy are being edited; null is the default.
    const [selected, setSelected] = useState<string | null>(null);
    const [scores, setScores] = useState<RouteScoreRow[] | null>(null);
    const [scoresFailed, setScoresFailed] = useState(false);
    const [scoresAttempt, setScoresAttempt] = useState(0);
    useEffect(() => {
        if (part !== "fallbacks") return;
        let live = true;
        setScoresFailed(false);
        void loadRouteScoresAction()
            .then((result) => {
                if (!live) return;
                if (result.rows) setScores(result.rows);
                else setScoresFailed(true);
            })
            .catch(() => (live ? setScoresFailed(true) : undefined));
        return () => {
            live = false;
        };
    }, [part, scoresAttempt]);
    // A profile change is the server's to make: it answers the routing it kept.
    const profileOp = (op: ProfileOp) => {
        if (!screen) return;
        void applyProfileOpAction(op)
            .catch(() => ({ error: t("routing.errors.failed") }))
            .then((result) => {
                if ("routing" in result && result.routing) {
                    const next = { ...screen, own: result.routing };
                    setScreen(next);
                    writeCache(next);
                    if (op.type === "add") setSelected(profilesOf(result.routing).at(-1)?.id ?? null);
                    return;
                }
                if (result.error) toast.show({ title: result.error });
            });
    };
    const reset = async () => {
        const ok = await confirm({
            title: t("routing.reset.title"),
            description: t("routing.reset.body"),
            confirmLabel: t("routing.reset.confirm"),
            danger: true
        });
        if (ok) commit(null, () => resetRoutingAction());
    };

    return (
        <section className="flex min-w-0 flex-col gap-6">
            {screen ? (
                <>
                    {screen.own ? (
                        <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-md border border-border px-3 py-2">
                            <p className={cn(settingType.hint, "min-w-0 flex-[1_1_16rem]")}>
                                {t("routing.own.body")}
                            </p>
                            <Button
                                className="ms-auto"
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => void reset()}
                            >
                                {t("routing.reset.action")}
                            </Button>
                        </div>
                    ) : (
                        <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-md border border-border bg-surface px-3 py-2">
                            <div className="min-w-0 flex-[1_1_16rem]">
                                <p className={cn(settingType.body, "text-foreground")}>
                                    {t("routing.following.title")}
                                </p>
                                <p className={settingType.hint}>
                                    {t("routing.following.body")}
                                </p>
                            </div>
                            <Button className="ms-auto" type="button" size="sm" onClick={() => save(screen.deployment)}>
                                {t("routing.following.customize")}
                            </Button>
                        </div>
                    )}
                    {part === "fallbacks" ? (
                        <>
                            <ProfilesEditor
                                value={screen.own ?? screen.deployment}
                                onOp={screen.own ? profileOp : undefined}
                                selected={selected}
                                onSelect={setSelected}
                            />
                            <FallbackEditor
                                value={screen.own ?? screen.deployment}
                                onChange={screen.own ? save : undefined}
                                providers={providers}
                                keys={screen.keys}
                                profileId={selected}
                            />
                            <SessionRoutingSettings
                                value={screen.own ?? screen.deployment}
                                onChange={screen.own ? save : undefined}
                            />
                            <RouteScores
                                rows={scores}
                                strategy={
                                    (
                                        profilesOf(screen.own ?? screen.deployment).find((entry) => entry.id === selected) ??
                                        activeProfileOf(screen.own ?? screen.deployment)
                                    ).strategy
                                }
                                failed={scoresFailed}
                                onRetry={() => setScoresAttempt((count) => count + 1)}
                            />
                        </>
                    ) : (
                        <CodingToolsEditor
                            value={screen.own ?? screen.deployment}
                            onChange={screen.own ? save : undefined}
                            providers={providers}
                        />
                    )}
                </>
            ) : failed ? (
                <LoadFailed onRetry={() => setAttempt((count) => count + 1)} />
            ) : (
                <EditorSkeleton />
            )}
            {part === "tools" ? <ConnectCard apiHost={apiHost} /> : null}
            {part === "tools" ? <EditorsCard /> : null}
            {confirmElement}
        </section>
    );
}

function LoadFailed({ onRetry }: { onRetry: () => void }) {
    const t = useTranslations("polar");
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-md border border-border px-3 py-3">
            <p className={cn(settingType.body, "min-w-0 flex-[1_1_16rem] text-muted-foreground")} role="alert">
                {t("routing.errors.load")}
            </p>
            <Button className="ms-auto" type="button" size="sm" variant="outline" onClick={onRetry}>
                {t("routing.retry")}
            </Button>
        </div>
    );
}

function EditorSkeleton() {
    return (
        <div className="flex flex-col gap-6" aria-hidden>
            <div className="flex flex-col gap-2">
                <Skeleton className="h-4 w-40" />
                <div className="flex flex-col gap-2 rounded-md border border-border p-2">
                    <Skeleton className="h-8 w-full" />
                    <Skeleton className="h-8 w-full" />
                </div>
            </div>
            <Skeleton className="h-12 w-full" />
            <div className="flex flex-col gap-2 rounded-md border border-border p-2">
                {Array.from({ length: 5 }, (_, index) => (
                    <Skeleton key={index} className="h-9 w-full" />
                ))}
            </div>
        </div>
    );
}

/** The two endpoints a coding tool is pointed at, on the deployment's own
 *  address, and where the key it signs in with is made. */
function ConnectCard({ apiHost }: { apiHost: string | null }) {
    const t = useTranslations("polar");
    const bases = gatewayBases(apiRoot(apiHost, useAppUrl()));
    const endpoints = [
        {
            id: "anthropic",
            title: t("routing.connect.anthropic"),
            hint: t("routing.connect.anthropicHint"),
            url: bases.anthropic,
            variables: ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"]
        },
        {
            id: "openai",
            title: t("routing.connect.openai"),
            hint: t("routing.connect.openaiHint"),
            url: bases.openai,
            variables: []
        }
    ];
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="min-w-0">
                <h3 className="text-sm font-medium text-foreground">
                    {t("routing.connect.title")}
                </h3>
                <p className={settingType.hint}>{t("routing.connect.intro")}</p>
            </div>
            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                {endpoints.map((endpoint) => (
                    <li key={endpoint.id} className="flex min-w-0 flex-col gap-1 px-3 py-2">
                        <p className={cn(settingType.body, "text-foreground")}>{endpoint.title}</p>
                        <p className={settingType.hint}>{endpoint.hint}</p>
                        <div className="flex min-w-0 items-center gap-2 rounded-md bg-field px-2 py-1">
                            <code className="min-w-0 flex-1 truncate font-mono text-xs" title={endpoint.url}>
                                {endpoint.url}
                            </code>
                            <CopyButton value={endpoint.url} label={endpoint.title} />
                        </div>
                        {endpoint.variables.length > 0 ? (
                            <div className={cn(settingType.hint, "flex flex-wrap items-center gap-1")}>
                                <span>{t("routing.connect.variables")}</span>
                                {endpoint.variables.map((name) => (
                                    <span key={name} className="inline-flex items-center gap-1">
                                        <code className="rounded bg-field px-1 font-mono">{name}</code>
                                        <CopyButton value={name} />
                                    </span>
                                ))}
                            </div>
                        ) : null}
                    </li>
                ))}
                <li className={cn(settingType.hint, "px-3 py-2")}>
                    {t.rich("routing.connect.key", {
                        link: (chunks) => (
                            <Link
                                key="link"
                                href="/account/api-keys"
                                className="text-primary hover:underline"
                            >
                                {chunks}
                            </Link>
                        )
                    })}
                </li>
            </ul>
        </section>
    );
}
