"use client";

/**
 * The state of Polar's work on the computer in one line, with Pause, Take over
 * and Stop: the floating bar's header and the card in a chat are the same.
 *
 * Pause holds the task where it is. Take over ends the answer so the person has
 * the computer, and offers to hand it back. Stop ends the task.
 */

import { useState } from "react";
import { Button } from "@polaris/ui";
import { Hand, Pause, Play, Square } from "lucide-react";
import type { ComputerStep } from "@/lib/polar/computer-steps";
import { useTranslations } from "@/components/i18n/i18n-provider";

export interface ComputerControlsProps {
    threadId: string;
    /** An answer is being written. */
    busy: boolean;
    /** The newest step, or null before one. */
    step: ComputerStep | null;
    stepDone: boolean;
    /** A permission card is waiting. */
    waiting: boolean;
    /** Ends the answer being written. */
    onStopAnswer: () => void;
    /** Sends the message that gives the task back to Polar. */
    onHandBack: (text: string) => void;
}

export function ComputerControls(props: ComputerControlsProps) {
    const t = useTranslations("polar");
    const [paused, setPaused] = useState(false);
    const [taken, setTaken] = useState(false);
    const [failed, setFailed] = useState(false);

    const send = async (action: "pause" | "resume" | "stop") => {
        setFailed(false);
        const response = await fetch("/api/polar/computer", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ threadId: props.threadId, action })
        }).catch(() => null);
        const answer = response?.ok ? ((await response.json()) as { ok: boolean }) : null;
        setFailed(!answer?.ok);
        return !!answer?.ok;
    };

    const pause = () => {
        const next = !paused;
        setPaused(next);
        void send(next ? "pause" : "resume").then((ok) => ok || setPaused(!next));
    };
    const stop = () => {
        setPaused(false);
        setTaken(false);
        void send("stop");
        props.onStopAnswer();
    };
    const takeOver = () => {
        setPaused(false);
        setTaken(true);
        void send("stop");
        props.onStopAnswer();
    };

    const target = props.step?.target || t("computer.thisComputer");
    const line = taken
        ? t("computer.controls.yours")
        : paused
          ? t("computer.controls.paused")
          : props.waiting
            ? t("computer.controls.waiting")
            : props.busy && props.step
              ? t(`computer.steps.${props.step.kind}.${props.stepDone ? "done" : "running"}`, { target })
              : props.busy
                ? t("computer.controls.thinking")
                : t("computer.controls.ready");

    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2" data-computer-controls>
            <p className="min-w-0 flex-1 basis-32 truncate text-sm text-foreground" title={line} aria-live="polite">
                {failed ? t("computer.controls.failed") : line}
            </p>
            {taken ? (
                <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={() => {
                        setTaken(false);
                        props.onHandBack(t("computer.controls.handBackMessage"));
                    }}
                >
                    <Play />
                    {t("computer.controls.handBack")}
                </Button>
            ) : props.busy || paused ? (
                <>
                    <Button type="button" size="sm" variant="secondary" onClick={pause}>
                        {paused ? <Play /> : <Pause />}
                        {t(paused ? "computer.controls.resume" : "computer.controls.pause")}
                    </Button>
                    <Button type="button" size="sm" variant="secondary" onClick={takeOver}>
                        <Hand />
                        {t("computer.controls.takeOver")}
                    </Button>
                    <Button type="button" size="sm" variant="danger" onClick={stop}>
                        <Square />
                        {t("computer.controls.stop")}
                    </Button>
                </>
            ) : null}
        </div>
    );
}
