"use client";

/**
 * "Create an image" or "Create a video" picked for the next message: which
 * model, what shape, and the way out. Picked per chat, gone once sent.
 */

import { useSyncExternalStore } from "react";
import * as catalog from "@/lib/polar/media/catalog";
import type { MediaPick } from "@/lib/polar/media/shared";
import { ModelPick } from "@/components/polar/media/model-pick";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Clapperboard, Image as ImageIcon, X } from "lucide-react";
import { useMediaModels } from "@/components/polar/media/media-api";
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger
} from "@polaris/ui";

const picks = new Map<string, MediaPick>();
const listeners = new Set<() => void>();

export function setMake(threadId: string, pick: MediaPick | null): void {
    if (pick) picks.set(threadId, pick);
    else picks.delete(threadId);
    for (const listener of listeners) listener();
}

export function startMake(threadId: string, kind: MediaPick["kind"]): void {
    setMake(threadId, { kind, model: null, aspect: null, seconds: null });
}

/** The pick for the message being sent, taken once. */
export function takeMake(threadId: string): MediaPick | null {
    const pick = picks.get(threadId) ?? null;
    if (pick) setMake(threadId, null);
    return pick;
}

/** "/image a red fox" typed out: the kind and what is left to send. */
export function parseMake(input: string): { kind: MediaPick["kind"]; text: string } | null {
    const found = /^\/(image|video)\s+([\s\S]+)$/.exec(input.trim());
    return found ? { kind: found[1] as MediaPick["kind"], text: found[2]! } : null;
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}

export function MakeChip({ threadId }: { threadId: string }) {
    const pick = useSyncExternalStore(
        subscribe,
        () => picks.get(threadId) ?? null,
        () => null
    );
    return pick ? <Chosen threadId={threadId} pick={pick} /> : null;
}

function Chosen({ threadId, pick }: { threadId: string; pick: MediaPick }) {
    const t = useTranslations("polar");
    const { data } = useMediaModels();
    const video = pick.kind === "video";
    const Icon = video ? Clapperboard : ImageIcon;
    const aspects = video ? catalog.VIDEO_ASPECTS : catalog.MEDIA_ASPECTS;
    const change = (patch: Partial<MediaPick>) => setMake(threadId, { ...pick, ...patch });
    const nothing = data && !data.models.some((model) => model.kind === pick.kind);
    return (
        <div className="flex w-full flex-wrap items-center gap-1 px-2 pt-2 text-sm">
            <Icon className="size-4 shrink-0" />
            <span className="me-1">{t(video ? "media.makeVideo" : "media.makeImage")}</span>
            {nothing ? (
                <span role="alert" className="text-xs text-muted-foreground">
                    {t("media.errors.no_model")}
                </span>
            ) : (
                <>
                    <ModelPick
                        models={data?.models ?? []}
                        kind={pick.kind}
                        value={pick.model}
                        fallback={video ? data?.settings.videoModel : data?.settings.imageModel}
                        onChange={(model) => change({ model })}
                        label={t(video ? "media.videoModel" : "media.imageModel")}
                    />
                    <Choice
                        label={t("media.shape")}
                        value={pick.aspect ?? t("media.auto")}
                        options={aspects.map((aspect) => ({
                            label: aspect,
                            pick: () => change({ aspect })
                        }))}
                    />
                    {video ? (
                        <Choice
                            label={t("media.length")}
                            value={t("media.seconds", {
                                count: pick.seconds ?? catalog.VIDEO_SECONDS_DEFAULT
                            })}
                            options={catalog.VIDEO_SECONDS.map((seconds) => ({
                                label: t("media.seconds", { count: seconds }),
                                pick: () => change({ seconds })
                            }))}
                        />
                    ) : null}
                </>
            )}
            <Button
                variant="ghost"
                size="icon-xs"
                className="ms-auto"
                aria-label={t("media.stopMaking")}
                title={t("media.stopMaking")}
                onClick={() => setMake(threadId, null)}
            >
                <X />
            </Button>
        </div>
    );
}

export function Choice({
    label,
    value,
    options
}: {
    label: string;
    value: string;
    options: readonly { label: string; pick: () => void }[];
}) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" aria-label={label} title={label}>
                    {value}
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
                {options.map((option) => (
                    <DropdownMenuItem key={option.label} onSelect={option.pick}>
                        {option.label}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
