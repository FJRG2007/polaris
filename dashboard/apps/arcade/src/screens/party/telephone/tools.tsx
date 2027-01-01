"use client";

/** The pen, fill, eraser, sizes and colors. Taken from the drawing game
 *  (`screens/party/draw/view.tsx` on feat/draw-and-guess): merge into one. */

import { useArcadeT } from "../../i18n";
import { Button, cn } from "@polaris/ui";
import type { Pen } from "../draw/canvas";
import type { InkChange } from "../../../lib/party/draw/ink";
import { INK_COLORS, INK_SIZES } from "../../../lib/party/draw/ink";
import { Brush, Eraser, PaintBucket, Trash2, Undo2 } from "lucide-react";

export function Tools({
    pen,
    setPen,
    ink,
    empty
}: {
    pen: Pen & { eraser: boolean };
    setPen: (pen: Pen & { eraser: boolean }) => void;
    ink: (change: InkChange) => void;
    empty: boolean;
}) {
    const t = useArcadeT();
    const tools = [
        { id: "pen", icon: Brush, on: !pen.fill && !pen.eraser, set: { fill: false, eraser: false } },
        { id: "fill", icon: PaintBucket, on: pen.fill, set: { fill: true, eraser: false } },
        { id: "eraser", icon: Eraser, on: pen.eraser, set: { fill: false, eraser: true } }
    ] as const;
    return (
        <div className="flex max-w-full flex-wrap items-center justify-center gap-x-4 gap-y-2">
            <div className="flex gap-1">
                {tools.map(({ id, icon: Icon, on, set }) => (
                    <Button
                        key={id}
                        size="sm"
                        variant={on ? "primary" : "outline"}
                        aria-pressed={on}
                        data-action={`tool-${id}`}
                        aria-label={t(`party.drawing.tools.${id}`)}
                        title={t(`party.drawing.tools.${id}`)}
                        onClick={() => setPen({ ...pen, ...set })}
                    >
                        <Icon className="h-4 w-4" aria-hidden />
                    </Button>
                ))}
                {(["undo", "clear"] as const).map((id) => {
                    const Icon = id === "undo" ? Undo2 : Trash2;
                    return (
                        <Button
                            key={id}
                            size="sm"
                            variant="outline"
                            data-action={id}
                            disabled={empty}
                            aria-label={t(`party.drawing.tools.${id}`)}
                            title={t(`party.drawing.tools.${id}`)}
                            onClick={() => ink({ do: id })}
                        >
                            <Icon className="h-4 w-4" aria-hidden />
                        </Button>
                    );
                })}
            </div>
            <div className="flex gap-1">
                {INK_SIZES.map((width, size) => (
                    <Button
                        key={width}
                        size="sm"
                        variant={size === pen.size ? "primary" : "outline"}
                        aria-pressed={size === pen.size}
                        aria-label={t("party.drawing.size", { number: size + 1 })}
                        title={t("party.drawing.size", { number: size + 1 })}
                        onClick={() => setPen({ ...pen, size })}
                    >
                        <span
                            aria-hidden
                            className="block rounded-full bg-current"
                            style={{ width: 4 + size * 4, height: 4 + size * 4 }}
                        />
                    </Button>
                ))}
            </div>
            <div className="flex max-w-full flex-wrap justify-center gap-1">
                {INK_COLORS.slice(1).map((hex, index) => {
                    const color = index + 1;
                    const on = pen.color === color && !pen.eraser;
                    return (
                        <button
                            key={hex}
                            type="button"
                            data-color={color}
                            aria-pressed={on}
                            aria-label={t(`party.drawing.colors.${color}` as never)}
                            title={t(`party.drawing.colors.${color}` as never)}
                            onClick={() => setPen({ ...pen, color, eraser: false })}
                            className={cn(
                                "h-8 w-8 rounded-full border-2 border-border transition-transform motion-reduce:transition-none",
                                on && "scale-110 ring-2 ring-primary ring-offset-2 ring-offset-background"
                            )}
                            style={{ background: hex }}
                        />
                    );
                })}
            </div>
        </div>
    );
}
