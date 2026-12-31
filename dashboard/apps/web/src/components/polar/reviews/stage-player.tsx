"use client";

/** An animation or clip block: the sandboxed frame and the controls over it. */

import { Button, cn } from "@polaris/ui";
import { useBoard } from "./board-context";
import { useEffect, useRef, useState } from "react";
import type { BlockOf } from "@/lib/review-boards/blocks";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";

/** The frame has no stylesheet of ours, so the theme is handed to it. */
function themeVariables(): Record<string, string> {
    const style = getComputedStyle(document.documentElement);
    const read = (name: string) => {
        const value = style.getPropertyValue(name).trim();
        // Tokens are stored as bare HSL channels in some themes.
        return /^[\d.]+\s/.test(value) ? `hsl(${value})` : value;
    };
    return {
        ink: getComputedStyle(document.body).color,
        "ink-muted": read("--muted-foreground"),
        accent: read("--primary"),
        surface: read("--surface"),
        rule: read("--border"),
        added: read("--success"),
        removed: read("--danger")
    };
}

export function StagePlayer({ block }: { block: BlockOf<"animation"> | BlockOf<"clip"> }) {
    const t = useTranslations("polar");
    const { board, openSource, guest } = useBoard();
    const frame = useRef<HTMLIFrameElement>(null);
    const [ready, setReady] = useState(false);
    const [height, setHeight] = useState(block.height === "auto" ? 240 : block.height);
    const [scenario, setScenario] = useState(block.scenarios?.[0]?.key);
    const [index, setIndex] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const steps = (() => {
        if (block.type === "clip") return block.markers;
        const path = block.scenarios?.find((item) => item.key === scenario)?.frames;
        return path ? path.map((key) => block.frames.find((item) => item.key === key)!) : block.frames;
    })();
    const step = steps[Math.min(index, steps.length - 1)]!;
    const duration = "duration" in step && typeof step.duration === "number" ? step.duration : 3000;

    useEffect(() => {
        const listen = (event: MessageEvent) => {
            // Only our own frame, whose origin is opaque, is listened to.
            if (event.source !== frame.current?.contentWindow || event.data?.source !== "wb-stage") return;
            const data = event.data as { type: string; height?: number; name?: string; message?: string };
            if (data.type === "ready") setReady(true);
            if (data.type === "height" && block.height === "auto")
                setHeight(Math.min(1200, Math.max(80, Number(data.height) || 80)));
            if (data.type === "open" && data.name && Object.hasOwn(block.code, data.name)) {
                const range = block.code[data.name]!;
                openSource(typeof range === "string" ? range : range.source);
            }
            if (data.type === "error") setError(String(data.message).slice(0, 300));
        };
        window.addEventListener("message", listen);
        return () => window.removeEventListener("message", listen);
    }, [block, openSource]);

    useEffect(() => {
        if (!ready) return;
        const to = frame.current?.contentWindow;
        to?.postMessage({ source: "wb-board", type: "theme", variables: themeVariables() }, "*");
        to?.postMessage({ source: "wb-board", type: "go", key: step.key, scenario, animate: playing }, "*");
    }, [ready, step.key, scenario, playing]);

    useEffect(() => {
        if (!playing) return;
        const timer = setTimeout(() => {
            if (index >= steps.length - 1) setPlaying(false);
            else setIndex(index + 1);
        }, duration);
        return () => clearTimeout(timer);
    }, [playing, index, steps.length, duration]);

    const move = (to: number) => {
        setPlaying(false);
        setIndex(Math.min(steps.length - 1, Math.max(0, to)));
    };

    return (
        <div className="space-y-2 rounded-md border border-border p-2">
            {block.scenarios ? (
                <div className="flex flex-wrap gap-1" role="group" aria-label={t("reviews.stage.scenario")}>
                    {block.scenarios.map((item) => (
                        <Button
                            key={item.key}
                            size="xs"
                            variant={item.key === scenario ? "secondary" : "ghost"}
                            aria-pressed={item.key === scenario}
                            onClick={() => {
                                setScenario(item.key);
                                move(0);
                            }}
                        >
                            {item.label}
                        </Button>
                    ))}
                </div>
            ) : null}
            <iframe
                // The version reloads the page when the block is rewritten.
                key={board.version}
                ref={frame}
                title={block.title}
                src={`/api/review-boards/${board.id}/frame/${block.id}${guest ? `?k=${encodeURIComponent(guest)}` : ""}`}
                sandbox="allow-scripts"
                onLoad={() => setError(null)}
                className="w-full border-0"
                style={{ height }}
            />
            {error ? <p className="text-xs text-danger-ink">{t("reviews.stage.error", { message: error })}</p> : null}
            <div className="flex items-center gap-1">
                <Button size="xs" variant="ghost" aria-label={t("reviews.stage.previous")} onClick={() => move(index - 1)}>
                    <ChevronLeft />
                </Button>
                <Button
                    size="xs"
                    variant="ghost"
                    aria-label={playing ? t("reviews.stage.pause") : t("reviews.stage.play")}
                    onClick={() => {
                        if (!playing && index >= steps.length - 1) setIndex(0);
                        setPlaying(!playing);
                    }}
                >
                    {playing ? <Pause /> : <Play />}
                </Button>
                <Button size="xs" variant="ghost" aria-label={t("reviews.stage.next")} onClick={() => move(index + 1)}>
                    <ChevronRight />
                </Button>
                <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
                    {steps.map((item, at) => (
                        <button
                            key={item.key}
                            type="button"
                            title={item.title}
                            aria-current={at === index ? "step" : undefined}
                            onClick={() => move(at)}
                            className={cn(
                                "shrink-0 rounded px-1.5 py-0.5 text-[0.6875rem] text-foreground-subtle hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                at === index && "bg-muted text-foreground"
                            )}
                        >
                            {"label" in item && typeof item.label === "string" ? item.label : item.title}
                        </button>
                    ))}
                </div>
            </div>
            <p className="text-xs">
                <span className="font-medium">{step.title}</span>
                {step.caption ? <span className="text-muted-foreground"> - {step.caption}</span> : null}
            </p>
            {step.code ? (
                <div className="flex flex-wrap gap-1">
                    {step.code.map((name) => {
                        const range = block.code[name]!;
                        const source = typeof range === "string" ? range : range.source;
                        return (
                            <Button key={name} size="xs" variant="outline" onClick={() => openSource(source)}>
                                {typeof range === "string" ? name : range.label}
                            </Button>
                        );
                    })}
                </div>
            ) : null}
        </div>
    );
}
