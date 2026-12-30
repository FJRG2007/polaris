"use client";

/** How a chess match is set up: the clock, the variant and the computer. */

import { Button } from "@polaris/ui";
import { useArcadeT } from "../../i18n";
import { useCallback, useEffect, useState } from "react";
import type { HouseRules } from "../../../lib/party/rules/options";
import {
    CHESS_OPTIONS,
    defaultChessRules,
    parseChessRules
} from "../../../lib/party/chess/options";

const KEY = "polaris.arcade.chess";

/** The last setup used on this device, kept for the next game. */
export function useChessRules() {
    const [rules, setRules] = useState<HouseRules>(defaultChessRules);
    useEffect(() => {
        try {
            const held = parseChessRules(JSON.parse(localStorage.getItem(KEY) ?? "{}"));
            if (held) setRules(held);
        } catch {
            // Nothing readable is kept, so the standard setup stands
        }
    }, []);
    const change = useCallback((next: HouseRules) => {
        setRules(next);
        try {
            localStorage.setItem(KEY, JSON.stringify(next));
        } catch {
            // Storage turned off: the choice lasts as long as the page
        }
    }, []);
    return [rules, change] as const;
}

export function ChessSetup({
    rules,
    onChange,
    options = ["clock", "variant", "strength"]
}: {
    rules: HouseRules;
    /** Left out where the reader is not the one to choose. */
    onChange?: (rules: HouseRules) => void;
    options?: readonly ("clock" | "variant" | "strength")[];
}) {
    const t = useArcadeT();
    const text = (key: string, value: string) =>
        key === "clock" && value !== "none"
            ? value
            : t(`party.chess.values.${value === "none" ? "noClock" : value}` as never);
    return (
        <div className="flex min-w-0 flex-col items-center gap-2 text-center">
            {options.map((key) => {
                const option = CHESS_OPTIONS[key]!;
                const held = String(rules[key] ?? option.default);
                const label = t(`party.chess.${key}` as never);
                if (option.type !== "choice") return null;
                if (!onChange)
                    return (
                        <p key={key} className="text-sm text-muted-foreground">
                            {label}: {text(key, held)}
                        </p>
                    );
                return (
                    <div key={key} className="flex min-w-0 flex-col items-center gap-1">
                        <p className="text-sm text-muted-foreground">{label}</p>
                        <div
                            role="group"
                            aria-label={label}
                            className="flex max-w-full flex-wrap justify-center gap-1"
                        >
                            {option.values.map((value) => (
                                <Button
                                    key={value}
                                    size="sm"
                                    variant={value === held ? "primary" : "outline"}
                                    aria-pressed={value === held}
                                    onClick={() => onChange({ ...rules, [key]: value })}
                                >
                                    {text(key, value)}
                                </Button>
                            ))}
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
