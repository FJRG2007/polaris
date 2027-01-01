"use client";

/** The party wheel: the disc, its result, what came before and its editor. */

import { Disc } from "./disc";
import { useState } from "react";
import { Editor } from "./editor";
import { Button } from "@polaris/ui";
import { useArcadeT } from "../../i18n";
import { playSound } from "../../kit/audio";
import { Confetti } from "../../kit/celebrate";
import type { MatchProps } from "../match-view";
import type { WheelView } from "../../../lib/party/wheel/game";

export function WheelBoard({
    view,
    extra,
    send
}: Pick<MatchProps, "view" | "send"> & { extra: WheelView }) {
    const t = useArcadeT();
    const [landed, setLanded] = useState(0);
    const [editing, setEditing] = useState(false);
    const { spin, champion, mode } = extra;
    const spinning = spin !== null && landed !== spin.seq;
    const result = spin && !spinning ? spin.slices[spin.index]!.label : null;
    const may = view.you.host || view.you.playerId !== null;
    const least = mode === "elimination" ? 2 : 1;
    const ended = champion !== null && !spinning;
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-3">
            <div
                aria-live="polite"
                className="flex min-h-[3.5rem] w-full min-w-0 flex-col items-center"
            >
                {result !== null && (
                    <p
                        key={spin!.seq}
                        data-result
                        className="kit-pop max-w-full break-words rounded-xl border-2 border-primary bg-primary/15 px-5 py-2 text-center text-2xl font-black"
                    >
                        {ended
                            ? t("party.wins", { name: champion })
                            : mode === "elimination"
                              ? t("party.wheel.out", { name: result })
                              : result}
                    </p>
                )}
                {result !== null && (ended || mode !== "elimination") && <Confetti key={spin!.seq} />}
            </div>
            <Disc
                slices={spin?.slices ?? extra.segments}
                spin={spin}
                spunMs={extra.spunMs}
                label={t("party.wheel.disc")}
                onRest={(seq) => {
                    setLanded(seq);
                    playSound("win");
                }}
            />
            <div className="flex max-w-full flex-wrap justify-center gap-2">
                {may && !ended && (
                    <Button
                        size="lg"
                        data-action="spin"
                        data-cursor
                        disabled={spinning || extra.segments.length < least}
                        onClick={() => void send({ type: "spin" })}
                    >
                        {t("party.wheel.spin")}
                    </Button>
                )}
                {view.you.host && ended && (
                    <Button size="lg" onClick={() => void send({ type: "rematch" })}>
                        {t("party.again")}
                    </Button>
                )}
                {view.you.host && (
                    <Button
                        variant="outline"
                        aria-expanded={editing}
                        data-action="edit"
                        onClick={() => setEditing(!editing)}
                    >
                        {t("party.wheel.edit")}
                    </Button>
                )}
            </div>
            {extra.segments.length === 0 && <p>{t("party.wheel.empty")}</p>}
            {view.you.host && editing && (
                <Editor
                    segments={extra.segments.length ? extra.segments : (spin?.slices ?? [])}
                    mode={mode}
                    onApply={(segments, next) => {
                        void send({ type: "wheel", segments, mode: next });
                        setEditing(false);
                    }}
                />
            )}
            {extra.history.length > (spinning ? 1 : 0) && (
                <div className="flex w-full min-w-0 flex-col items-center gap-1">
                    <h2 className="text-sm text-muted-foreground">{t("party.wheel.history")}</h2>
                    <ol className="flex max-w-full flex-wrap justify-center gap-1">
                        {extra.history.slice(spinning ? 1 : 0).map((label, index) => (
                            <li
                                key={extra.history.length - index}
                                className="max-w-full truncate rounded-full border border-border bg-muted px-3 py-0.5 text-sm"
                            >
                                {label}
                            </li>
                        ))}
                    </ol>
                </div>
            )}
        </div>
    );
}
