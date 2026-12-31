"use client";

/** The color a player asks for, in any game that has them, or a random one. */

import { RadioGroup } from "@polaris/ui";
import { useArcadeT } from "../../i18n";
import { PAWN_COLORS } from "../race/pawn";
import { useCallback, useEffect, useState } from "react";
import { CHESS_COLORS, SEAT_COLORS } from "../palette";
import type { PartyKind } from "../../../lib/party/schema";
import { colorWishSchema } from "../../../lib/party/schema";
import { COLOR_NAMES, type ColorWish } from "../../../lib/party/colors";

/** The hex of each of a game's colors, in the order of their names. */
export function colorSwatches(kind: PartyKind): readonly string[] {
    if (kind === "chess") return [CHESS_COLORS.white.fill, CHESS_COLORS.black.fill];
    if (kind === "parchis" || kind === "goose") return PAWN_COLORS.slice(0, COLOR_NAMES[kind]!.length);
    return kind === "quiz" || kind === "trivia" ? [] : SEAT_COLORS[kind];
}

const keyOf = (kind: PartyKind) => `polaris.arcade.color.${kind}`;

/** The color last asked for on this device, or null where none ever was. */
export function useColorWish(kind: PartyKind) {
    const [wish, setWish] = useState<ColorWish | null>(null);
    useEffect(() => {
        try {
            const held = colorWishSchema.safeParse(
                JSON.parse(localStorage.getItem(keyOf(kind)) ?? "null")
            );
            const count = COLOR_NAMES[kind]?.length ?? 0;
            if (held.success && (held.data === "random" || held.data < count)) setWish(held.data);
        } catch {
            // Nothing readable is kept
        }
    }, [kind]);
    const change = useCallback(
        (next: ColorWish) => {
            setWish(next);
            try {
                localStorage.setItem(keyOf(kind), JSON.stringify(next));
            } catch {
                // Storage turned off: the choice lasts as long as the page
            }
        },
        [kind]
    );
    return [wish, change] as const;
}

export function ColorPick({
    kind,
    value,
    onChange,
    taken = [],
    hint
}: {
    kind: PartyKind;
    value: ColorWish | null;
    onChange: (wish: ColorWish) => void;
    /** Colors somebody else holds. */
    taken?: readonly ColorWish[];
    hint?: string;
}) {
    const t = useArcadeT();
    const names = COLOR_NAMES[kind];
    if (!names) return null;
    const swatches = colorSwatches(kind);
    const label = t("party.colors.label");
    return (
        <div className="flex min-w-0 flex-col items-center gap-1 text-center">
            <p className="text-sm text-muted-foreground">{label}</p>
            <RadioGroup
                aria-label={label}
                orientation="horizontal"
                className="justify-center"
                value={value === null ? null : String(value)}
                onValueChange={(next) => onChange(next === "random" ? next : Number(next))}
                options={[
                    ...names.map((name, color) => ({
                        value: String(color),
                        disabled: taken.includes(color),
                        label: (
                            <span className="flex items-center gap-1.5">
                                <span
                                    aria-hidden
                                    className="h-4 w-4 shrink-0 rounded-full border border-border-strong"
                                    style={{ background: swatches[color] }}
                                />
                                {t(`party.colors.names.${name}` as never)}
                            </span>
                        )
                    })),
                    { value: "random", label: t("party.colors.random") }
                ]}
            />
            {hint && <p className="max-w-md text-xs text-muted-foreground">{hint}</p>}
        </div>
    );
}
