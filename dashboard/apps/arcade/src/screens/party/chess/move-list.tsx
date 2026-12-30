"use client";

/** The moves so far, to walk back through, and the game as PGN. */

import { useArcadeT } from "../../i18n";
import { Button, cn } from "@polaris/ui";
import { useEffect, useRef, useState } from "react";
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight } from "lucide-react";

export function MoveList({
    san,
    shown,
    show
}: {
    san: readonly string[];
    /** How many moves are on the board. */
    shown: number;
    show: (plies: number) => void;
}) {
    const t = useArcadeT();
    const list = useRef<HTMLOListElement>(null);
    useEffect(() => {
        const box = list.current;
        if (box && shown === san.length) box.scrollTop = box.scrollHeight;
    }, [shown, san.length]);
    const steps = [
        { key: "first", icon: ChevronFirst, to: 0 },
        { key: "previous", icon: ChevronLeft, to: Math.max(0, shown - 1) },
        { key: "next", icon: ChevronRight, to: Math.min(san.length, shown + 1) },
        { key: "latest", icon: ChevronLast, to: san.length }
    ] as const;
    const cell = (ply: number) =>
        san[ply - 1] !== undefined && (
            <button
                type="button"
                aria-current={shown === ply ? "step" : undefined}
                onClick={() => show(ply)}
                className={cn(
                    "rounded px-1 text-left tabular-nums hover:bg-muted",
                    shown === ply && "bg-muted font-bold"
                )}
            >
                {san[ply - 1]}
            </button>
        );
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <ol
                ref={list}
                aria-label={t("party.chess.moveList")}
                className="max-h-24 min-h-6 overflow-y-auto text-sm lg:max-h-72"
            >
                {Array.from({ length: Math.ceil(san.length / 2) }, (_, turn) => (
                    <li key={turn} className="grid grid-cols-[2.5rem_1fr_1fr] gap-1">
                        <span className="text-muted-foreground">{turn + 1}.</span>
                        {cell(turn * 2 + 1)}
                        {cell(turn * 2 + 2)}
                    </li>
                ))}
            </ol>
            <div className="flex justify-center gap-1">
                {steps.map(({ key, icon: Icon, to }) => (
                    <Button
                        key={key}
                        variant="ghost"
                        size="sm"
                        aria-label={t(`party.chess.${key}`)}
                        title={t(`party.chess.${key}`)}
                        aria-disabled={to === shown}
                        onClick={() => show(to)}
                    >
                        <Icon className="h-4 w-4" aria-hidden />
                    </Button>
                ))}
            </div>
        </div>
    );
}

export function PgnPanel({ pgn }: { pgn: string }) {
    const t = useArcadeT();
    const field = useRef<HTMLTextAreaElement>(null);
    const [copied, setCopied] = useState(false);
    useEffect(() => setCopied(false), [pgn]);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(pgn);
            setCopied(true);
        } catch {
            // No clipboard over plain HTTP: left selected, to copy by hand
            field.current?.select();
        }
    };
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <textarea
                ref={field}
                readOnly
                rows={5}
                value={pgn}
                aria-label={t("party.chess.pgn")}
                className="w-full min-w-0 resize-none rounded-md border border-border bg-background p-2 font-mono text-xs"
            />
            <div className="flex flex-wrap justify-center gap-1">
                <Button size="sm" variant="outline" onClick={() => void copy()}>
                    {copied ? t("party.chess.copied") : t("party.chess.copy")}
                </Button>
                <Button size="sm" variant="ghost" asChild>
                    <a
                        href={`data:application/x-chess-pgn;charset=utf-8,${encodeURIComponent(pgn)}`}
                        download="polaris-chess.pgn"
                    >
                        {t("party.chess.download")}
                    </a>
                </Button>
            </div>
        </div>
    );
}
