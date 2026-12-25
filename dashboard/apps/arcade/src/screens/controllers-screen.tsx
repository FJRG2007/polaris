"use client";

/**
 * `/games/controllers`: the controllers connected now, a live view to test
 * them, and each family's remapping by "press the button you want". Saved to the
 * account and applied to every game. Button glyphs are drawn here.
 */

import Link from "next/link";
import { useArcadeT } from "./i18n";
import { ArrowLeft, Gamepad2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, Card, CardBody } from "@polaris/ui";
import { useControllerSettings } from "../lib/controllers/client";
import {
    assignButton,
    buttonLabel,
    FAMILIES,
    readPads,
    resetFamily,
    type Family,
    type Pad
} from "../lib/controllers/input";

/** The buttons offered for remapping: all but Home, which the system keeps. */
const INDEXES = Array.from({ length: 16 }, (_, i) => i);

const SHAPES = {
    cross: <path d="M4 4l8 8M12 4l-8 8" />,
    circle: <circle cx="8" cy="8" r="5" />,
    square: <rect x="3.5" y="3.5" width="9" height="9" />,
    triangle: <path d="M8 3l5.5 9.5h-11z" />
};
const ROTATION = { up: 0, right: 90, down: 180, left: 270 };

/** A button's name in the reader's language. */
function useButtonName(): (family: Family, index: number) => string {
    const t = useArcadeT();
    return (family, index) => {
        const label = buttonLabel(family, index);
        if (label.kind === "text") return index === 16 ? t("controllers.home") : label.text;
        const key = label.kind === "shape" ? label.shape : label.direction;
        return t(`controllers.${label.kind}.${key}` as never);
    };
}

/** A button as this family prints it: a shape, an arrow or letters. */
function Glyph({ family, index, lit }: { family: Family; index: number; lit?: boolean }) {
    const label = buttonLabel(family, index);
    const name = useButtonName()(family, index);
    return (
        <span
            role="img"
            aria-label={name}
            title={name}
            data-pressed={lit || undefined}
            className={`inline-flex h-8 min-w-8 shrink-0 items-center justify-center rounded-full border px-2 text-xs font-semibold ${
                lit ? "border-primary bg-primary text-primary-foreground" : "bg-muted"
            }`}
        >
            {label.kind === "text" ? (
                name
            ) : (
                <svg
                    viewBox="0 0 16 16"
                    className="h-4 w-4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    aria-hidden
                >
                    {label.kind === "shape" ? (
                        SHAPES[label.shape]
                    ) : (
                        <g transform={`rotate(${ROTATION[label.direction]} 8 8)`}>
                            {label.kind === "arrow" ? (
                                <path d="M8 13V3M4 7l4-4 4 4" />
                            ) : (
                                <>
                                    <circle cx="8" cy="8" r="6.5" />
                                    <circle cx="8" cy="4.5" r="2" fill="currentColor" />
                                </>
                            )}
                        </g>
                    )}
                </svg>
            )}
        </span>
    );
}

/** The pads as they are now, read every frame and redrawn only on a change. */
function useLivePads(onFrame: () => void): Pad[] {
    const [pads, setPads] = useState<Pad[]>([]);
    const frame = useRef(onFrame);
    frame.current = onFrame;
    useEffect(() => {
        let id = 0;
        let last = "";
        const tick = () => {
            const now = readPads();
            const seen = JSON.stringify(
                now.map((p) => [p.index, p.id, p.buttons, p.axes.map((a) => a.toFixed(1))])
            );
            if (seen !== last) {
                last = seen;
                setPads(now);
            }
            frame.current();
            id = requestAnimationFrame(tick);
        };
        tick();
        return () => cancelAnimationFrame(id);
    }, []);
    return pads;
}

export function ControllersScreen() {
    const t = useArcadeT();
    const nameOf = useButtonName();
    const { settings, save } = useControllerSettings();
    const [chosen, setChosen] = useState<Family | null>(null);
    const [waiting, setWaiting] = useState<number | null>(null);
    const [failed, setFailed] = useState(false);
    // Armed once everything is let go, so the press that asked is not the answer
    const armed = useRef(false);

    const change = (next: typeof settings) => {
        setFailed(false);
        void save(next).then((ok) => setFailed(!ok));
    };

    const capture = () => {
        if (waiting === null) return;
        // Read without the remapping: the answer is the button on the pad itself
        const held = readPads()
            .filter((pad) => pad.family === family)
            .flatMap((pad) => INDEXES.filter((i) => pad.buttons[i]! > 0.5));
        if (!armed.current) {
            armed.current = held.length === 0;
            return;
        }
        if (held.length === 0) return;
        armed.current = false;
        setWaiting(null);
        change(assignButton(settings, family, waiting, held[0]!));
    };

    const pads = useLivePads(capture);
    const family: Family = chosen ?? pads[0]?.family ?? "xbox";
    const present = pads.some((pad) => pad.family === family);
    const remap = settings.families[family];

    useEffect(() => {
        if (waiting === null) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") setWaiting(null);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [waiting]);

    const stick = (x = 0, y = 0) => `${x.toFixed(1)}, ${y.toFixed(1)}`;

    return (
        <div className="mx-auto w-full max-w-3xl px-4 py-6">
            <Button asChild variant="ghost" size="sm">
                <Link href="/games">
                    <ArrowLeft className="h-4 w-4" aria-hidden />
                    {t("controllers.back")}
                </Link>
            </Button>
            <h1 className="mt-3 text-xl font-semibold">{t("controllers.title")}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{t("controllers.intro")}</p>

            <h2 className="mt-6 text-sm font-semibold">{t("controllers.connected")}</h2>
            {pads.length === 0 ? (
                <p role="status" className="mt-2 text-sm text-muted-foreground">
                    {t("controllers.none")}
                </p>
            ) : (
                <ul className="mt-2 flex flex-col gap-3">
                    {pads.map((pad) => (
                        <li key={pad.index}>
                            <Card>
                                <CardBody className="flex min-w-0 flex-col gap-3">
                                    <div className="flex min-w-0 items-center gap-2">
                                        <Gamepad2 className="h-5 w-5 shrink-0" aria-hidden />
                                        <p
                                            className="min-w-0 flex-1 truncate font-medium"
                                            title={pad.name}
                                        >
                                            {pad.name}
                                        </p>
                                        <span className="shrink-0 text-xs text-muted-foreground">
                                            {t(`controllers.family.${pad.family}` as never)}
                                        </span>
                                    </div>
                                    {!pad.standard && (
                                        <p className="text-xs text-muted-foreground">
                                            {t("controllers.unrecognized")}
                                        </p>
                                    )}
                                    <p className="text-xs text-muted-foreground">
                                        {t("controllers.testing")}
                                    </p>
                                    <div className="flex flex-wrap gap-2">
                                        {pad.buttons.map((value, i) => (
                                            <Glyph
                                                key={i}
                                                family={pad.family}
                                                index={i}
                                                lit={value > 0.5}
                                            />
                                        ))}
                                    </div>
                                    <p className="text-xs tabular-nums text-muted-foreground">
                                        {t("controllers.stick", {
                                            left: stick(pad.axes[0], pad.axes[1]),
                                            right: stick(pad.axes[2], pad.axes[3])
                                        })}
                                    </p>
                                </CardBody>
                            </Card>
                        </li>
                    ))}
                </ul>
            )}

            <h2 className="mt-6 text-sm font-semibold">{t("controllers.buttons")}</h2>
            <div className="mt-2 flex flex-wrap gap-2">
                {FAMILIES.map((one) => (
                    <Button
                        key={one}
                        size="sm"
                        variant={one === family ? "secondary" : "ghost"}
                        aria-pressed={one === family}
                        onClick={() => {
                            setWaiting(null);
                            setChosen(one);
                        }}
                    >
                        {t(`controllers.family.${one}` as never)}
                    </Button>
                ))}
            </div>
            {!present && (
                <p className="mt-2 text-sm text-muted-foreground">{t("controllers.needPad")}</p>
            )}
            {waiting !== null && (
                <div
                    role="status"
                    className="mt-3 flex flex-wrap items-center gap-2 text-sm font-medium"
                >
                    <span className="min-w-0">
                        {t("controllers.waiting", { button: nameOf(family, waiting) })}
                    </span>
                    <Button size="sm" variant="outline" onClick={() => setWaiting(null)}>
                        {t("controllers.cancel")}
                    </Button>
                </div>
            )}
            {failed && (
                <p role="alert" className="mt-3 text-sm text-destructive">
                    {t("controllers.saveFailed")}
                </p>
            )}
            <ul className="mt-3 divide-y rounded-md border">
                {INDEXES.map((i) => (
                    <li key={i} className="flex flex-wrap items-center gap-3 px-3 py-2">
                        <span className="text-xs text-muted-foreground">
                            {t("controllers.action")}
                        </span>
                        <Glyph family={family} index={i} />
                        <span className="text-xs text-muted-foreground">
                            {t("controllers.uses")}
                        </span>
                        <Glyph family={family} index={remap?.[i] ?? i} />
                        <Button
                            size="sm"
                            variant="outline"
                            className="ms-auto"
                            disabled={!present}
                            aria-label={t("controllers.remapLabel", {
                                button: nameOf(family, i)
                            })}
                            onClick={() => {
                                armed.current = false;
                                setWaiting(i);
                            }}
                        >
                            {t("controllers.remap")}
                        </Button>
                    </li>
                ))}
            </ul>
            <Button
                className="mt-3"
                variant="outline"
                disabled={!remap}
                onClick={() => change(resetFamily(settings, family))}
            >
                {t("controllers.reset")}
            </Button>
        </div>
    );
}
