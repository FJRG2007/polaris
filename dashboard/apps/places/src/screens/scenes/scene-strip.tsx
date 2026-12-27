"use client";

/**
 * The place's scenes as tiles: press to turn one on, press again to put
 * everything back.
 */

import Link from "next/link";
import * as actions from "./actions";
import { SceneTvDialog } from "./scene-tv-dialog";
import { usePlacesT } from "../use-places-t";
import { hostUi } from "@polaris/app-host/client";
import { Badge, Button, Card, Skeleton, cn, useToast } from "@polaris/ui";
import { newAutomationHref } from "../../lib/automation-kinds";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
    SceneView,
    RestoreProblem,
    SceneCandidate,
    SceneChange
} from "../../lib/scenes";
import { BedDouble, Coffee, Film, House, Moon, PartyPopper, Sparkles, Sun, Tv } from "lucide-react";

const { readSnapshot, writeSnapshot } = hostUi.snapshotCache;
const { runAction } = hostUi.runAction;

/** How long the tab's copy is painted while the list is read again. */
const CACHE_MS = 30_000;

const ICONS = {
    sparkles: Sparkles,
    film: Film,
    moon: Moon,
    sun: Sun,
    bed: BedDouble,
    house: House,
    party: PartyPopper,
    coffee: Coffee
} as const;

/** Soft while off, filled while on; theme tokens, so each theme keeps its contrast. */
const COLORS = {
    primary: {
        off: "border-border bg-primary/10 text-foreground",
        on: "border-primary bg-primary text-primary-foreground",
        icon: "text-primary"
    },
    green: {
        off: "border-success-edge bg-success-soft text-foreground",
        on: "border-success-solid bg-success-solid text-success-foreground",
        icon: "text-success-ink"
    },
    amber: {
        off: "border-warning-edge bg-warning-soft text-foreground",
        on: "border-warning-solid bg-warning-solid text-warning-foreground",
        icon: "text-warning-ink"
    },
    red: {
        off: "border-danger-edge bg-danger-soft text-foreground",
        on: "border-danger-solid bg-danger-solid text-danger-foreground",
        icon: "text-danger-ink"
    },
    neutral: {
        off: "border-border bg-muted text-foreground",
        on: "border-foreground bg-foreground text-background",
        icon: "text-muted-foreground"
    }
} as const;

export function SceneStrip({ placeId, cacheKey }: { placeId: string; cacheKey: string }) {
    const t = usePlacesT();
    const toast = useToast();
    const key = `places-scenes:${cacheKey}`;
    const [data, setData] = useState<actions.SceneStripData | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [problems, setProblems] = useState<readonly RestoreProblem[]>([]);
    const showing = useRef(key);
    const [linking, setLinking] = useState<SceneView | null>(null);

    const load = useCallback(async () => {
        const result = await runAction(() => actions.listScenesAction(placeId), setError);
        if (!result || showing.current !== key) return;
        if (result.data) {
            setData(result.data);
            writeSnapshot(key, result.data);
        } else if (result.error) {
            setError(result.error);
        }
    }, [key, placeId]);

    useEffect(() => {
        showing.current = key;
        setData(readSnapshot<actions.SceneStripData>(key, CACHE_MS)?.value ?? null);
        setError("");
        setProblems([]);
        void load();
        const onShow = () => {
            if (document.visibilityState === "visible") void load();
        };
        document.addEventListener("visibilitychange", onShow);
        return () => document.removeEventListener("visibilitychange", onShow);
    }, [key, load]);

    const paint = (id: string, active: boolean) =>
        setData((current) =>
            current
                ? {
                      ...current,
                      scenes: current.scenes.map((scene) =>
                          scene.id === id ? { ...scene, active } : scene
                      )
                  }
                : current
        );

    const press = async (scene: SceneView) => {
        setError("");
        setProblems([]);
        setBusy(scene.id);
        paint(scene.id, !scene.active);
        const result = await runAction(
            () => actions.setSceneActiveAction(scene.id, !scene.active),
            setError
        );
        if (!result || result.error) {
            paint(scene.id, scene.active);
            if (result?.error) setError(result.error);
        } else {
            setProblems(result.problems ?? []);
            // One turned on may have taken devices from another.
            await load();
        }
        setBusy(null);
    };

    /** Shown done at once; put back, and said why, when it is refused. */
    const change = async (candidate: SceneCandidate, asked: SceneChange) => {
        const before = data;
        const next: SceneCandidate = {
            ...candidate,
            marked: candidate.marked || asked === "mark",
            published: candidate.published || asked === "publish",
            enabled: candidate.enabled || asked !== "mark"
        };
        const done = next.marked && next.published && next.enabled;
        setError("");
        setBusy(candidate.id);
        setData((current) =>
            current
                ? {
                      ...current,
                      candidates: done
                          ? current.candidates.filter((row) => row.id !== candidate.id)
                          : current.candidates.map((row) => (row.id === candidate.id ? next : row))
                  }
                : current
        );
        const result = await runAction(
            () => actions.changeSceneCandidateAction(candidate.id, asked),
            setError
        );
        if (!result || result.error || result.refused) {
            setData(before);
            toast.show({
                title:
                    result?.error ??
                    t(`scenes.refused.${result?.refused ?? "invalid"}`, { name: candidate.name })
            });
        } else await load();
        setBusy(null);
    };

    // Nothing to show and nothing to offer: a reader who may not press any.
    if (data && !data.scenes.length && !data.candidates?.length && !data.canCreate && !error)
        return null;

    return (
        <section aria-label={t("scenes.title")} className="flex min-w-0 flex-col gap-2">
            <h2 className="text-sm font-medium">{t("scenes.title")}</h2>
            {!data ? (
                error ? null : (
                    <div className="flex flex-wrap gap-2" aria-hidden>
                        <Skeleton className="h-24 w-40" />
                        <Skeleton className="h-24 w-40" />
                    </div>
                )
            ) : data.scenes.length === 0 ? (
                <Card className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <p className="min-w-0 flex-[1_1_16rem] text-sm text-muted-foreground">
                        {t("scenes.empty")}
                    </p>
                    <Button asChild variant="outline">
                        <Link href={newAutomationHref(placeId)}>{t("scenes.create")}</Link>
                    </Button>
                </Card>
            ) : (
                <ul className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                    {data.scenes.map((scene) => {
                        const Icon = ICONS[scene.icon];
                        const color = COLORS[scene.color];
                        return (
                            <li key={scene.id} className="relative min-w-0">
                                <button
                                    type="button"
                                    aria-pressed={scene.active}
                                    disabled={busy !== null}
                                    onClick={() => void press(scene)}
                                    className={cn(
                                        "flex min-h-24 w-full flex-col items-start justify-between gap-2 rounded-xl border p-3 text-start transition-colors disabled:cursor-wait sm:w-40",
                                        scene.active ? color.on : color.off
                                    )}
                                >
                                    <Icon
                                        className={cn(
                                            "size-7 shrink-0",
                                            !scene.active && color.icon
                                        )}
                                        aria-hidden
                                    />
                                    <span className="flex w-full min-w-0 flex-col">
                                        <span className="truncate text-sm font-semibold">
                                            {scene.name}
                                        </span>
                                        <span className="truncate text-xs">
                                            {scene.active ? t("scenes.on") : t("scenes.off")}
                                        </span>
                                    </span>
                                </button>
                                {data.canCreate ? (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className={cn(
                                            "absolute end-1 top-1 size-8 p-0",
                                            scene.active && "text-inherit"
                                        )}
                                        aria-label={`${t("scenes.tv.title")}: ${scene.name}`}
                                        onClick={() => setLinking(scene)}
                                    >
                                        <Tv className="size-4" aria-hidden />
                                    </Button>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            )}
            {linking ? (
                <SceneTvDialog scene={linking} onClose={() => setLinking(null)} />
            ) : null}
            {data?.candidates?.length ? (
                <Card className="flex min-w-0 flex-col gap-2 px-4 py-3">
                    <p className="text-sm text-muted-foreground">{t("scenes.candidates")}</p>
                    <ul className="flex flex-col gap-2">
                        {data.candidates.map((candidate) => {
                            const button = (asked: SceneChange, label: string) => (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={busy !== null || !candidate.canEdit}
                                    title={candidate.canEdit ? undefined : t("scenes.readOnly")}
                                    onClick={() => void change(candidate, asked)}
                                >
                                    {label}
                                </Button>
                            );
                            return (
                                <li
                                    key={candidate.id}
                                    className="flex min-w-0 flex-wrap items-center gap-2"
                                >
                                    <span className="flex min-w-0 flex-[1_1_12rem] items-center gap-2">
                                        <Link
                                            href={`/automations/${candidate.id}`}
                                            className="truncate text-sm font-medium hover:underline"
                                            title={candidate.name}
                                        >
                                            {candidate.name}
                                        </Link>
                                        {!candidate.published ? (
                                            <Badge variant="neutral">{t("scenes.draft")}</Badge>
                                        ) : null}
                                    </span>
                                    {!candidate.marked ? button("mark", t("scenes.make")) : null}
                                    {!candidate.published
                                        ? button("publish", t("scenes.publish"))
                                        : !candidate.enabled
                                          ? button("enable", t("scenes.enable"))
                                          : null}
                                </li>
                            );
                        })}
                    </ul>
                    {data.candidates.some((candidate) => !candidate.canEdit) ? (
                        <p className="text-xs text-muted-foreground">{t("scenes.readOnly")}</p>
                    ) : null}
                </Card>
            ) : null}
            {error ? (
                <p role="alert" className="text-sm text-danger-ink">
                    {error}
                </p>
            ) : null}
            {problems.length > 0 ? (
                <div role="status" className="text-sm text-muted-foreground">
                    <p>{t("scenes.partial")}</p>
                    <ul className="list-disc ps-5">
                        {problems.map((problem, at) => (
                            <li key={at} className="break-words">
                                {t(`scenes.reasons.${problem.reason}`, { name: problem.name })}
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
        </section>
    );
}
