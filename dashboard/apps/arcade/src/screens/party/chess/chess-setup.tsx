"use client";

/** How a chess match is set up: the clock, the variant and the computer. */

import { useArcadeT } from "../../i18n";
import { useCallback, useEffect, useState } from "react";
import { Input, RadioGroup, SegmentedControl } from "@polaris/ui";
import type { HouseRules } from "../../../lib/party/rules/options";
import {
    CHESS_OPTIONS,
    CLOCK_CATEGORIES,
    clockIncrementSchema,
    clockMinutesSchema,
    defaultChessRules,
    parseChessRules,
    parseClock
} from "../../../lib/party/chess/options";

const KEY = "polaris.arcade.chess";
/** What a clock of one's own starts from. */
const OWN_CLOCK = "20+10";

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

const categoryOf = (clock: string) =>
    CLOCK_CATEGORIES.find((each) => (each.presets as readonly string[]).includes(clock))?.id;

/** A clock said in words. */
function useClockWords() {
    const t = useArcadeT();
    return (clock: string) => {
        const held = parseClock(clock);
        if (!held) return t("party.chess.values.noClock");
        return held.seconds
            ? t("party.chess.clocks.timed", { minutes: held.minutes, seconds: held.seconds })
            : t("party.chess.clocks.plain", { minutes: held.minutes });
    };
}

/** One number of a clock of one's own, sent once it is one the clock takes. */
function ClockField({
    label,
    value,
    schema,
    onCommit
}: {
    label: string;
    value: number;
    schema: typeof clockMinutesSchema;
    onCommit: (value: number) => void;
}) {
    const t = useArcadeT();
    const [typed, setTyped] = useState(String(value));
    useEffect(() => setTyped(String(value)), [value]);
    const parsed = schema.safeParse(typed === "" ? NaN : Number(typed));
    const commit = () => {
        if (parsed.success && parsed.data !== value) onCommit(parsed.data);
    };
    const wrong = typed !== "" && !parsed.success;
    return (
        <label className="flex min-w-0 flex-col items-center gap-1 text-sm">
            <span>{label}</span>
            <Input
                value={typed}
                inputMode="numeric"
                maxLength={3}
                className="w-24 text-center"
                aria-invalid={wrong}
                onChange={(event) => setTyped(event.target.value.replace(/\D/g, ""))}
                onBlur={commit}
                onKeyDown={(event) => {
                    if (event.key === "Enter") commit();
                }}
            />
            <span role="alert" className="text-xs text-danger empty:hidden">
                {wrong &&
                    t("party.chess.clocks.range", {
                        min: schema.minValue!,
                        max: schema.maxValue!
                    })}
            </span>
        </label>
    );
}

function ClockChoice({ held, onPick }: { held: string; onPick: (clock: string) => void }) {
    const t = useArcadeT();
    const words = useClockWords();
    const [custom, setCustom] = useState(false);
    const own = custom || (held !== "none" && !categoryOf(held));
    const clock = parseClock(held) ?? parseClock(OWN_CLOCK)!;
    const option = (value: string, category: string) => ({
        value,
        label: t(`party.chess.clocks.${category}` as never),
        description: (
            <>
                <span className="block text-foreground">{words(value)}</span>
                <span className="block">{t(`party.chess.clocks.${category}Hint` as never)}</span>
            </>
        )
    });
    const label = t("party.chess.clock");
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-2">
            <p className="text-sm text-muted-foreground">{label}</p>
            <RadioGroup
                aria-label={label}
                variant="card"
                className="grid w-full max-w-2xl grid-cols-1 sm:grid-cols-2 md:grid-cols-4"
                value={own ? "custom" : held}
                onValueChange={(value) => {
                    setCustom(value === "custom");
                    if (value !== "custom") onPick(value);
                    else if (held === "none") onPick(OWN_CLOCK);
                }}
                options={[
                    ...CLOCK_CATEGORIES.flatMap((category) =>
                        category.presets.map((preset) => option(preset, category.id))
                    ),
                    {
                        value: "none",
                        label: t("party.chess.values.noClock"),
                        description: t("party.chess.clocks.noneHint")
                    },
                    {
                        value: "custom",
                        label: t("party.chess.clocks.custom"),
                        description: own ? words(held) : t("party.chess.clocks.customHint")
                    }
                ]}
            />
            {own && (
                <div className="flex min-w-0 flex-wrap items-start justify-center gap-3">
                    <ClockField
                        label={t("party.chess.clocks.minutes")}
                        value={clock.minutes}
                        schema={clockMinutesSchema}
                        onCommit={(minutes) => onPick(`${minutes}+${clock.seconds}`)}
                    />
                    <ClockField
                        label={t("party.chess.clocks.increment")}
                        value={clock.seconds}
                        schema={clockIncrementSchema}
                        onCommit={(seconds) => onPick(`${clock.minutes}+${seconds}`)}
                    />
                </div>
            )}
        </div>
    );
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
    const words = useClockWords();
    const text = (value: string) => t(`party.chess.values.${value}` as never);
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-3 text-center">
            {options.map((key) => {
                const option = CHESS_OPTIONS[key]!;
                const held = String(rules[key] ?? option.default);
                const label = t(`party.chess.${key}` as never);
                if (option.type !== "choice") return null;
                if (!onChange)
                    return (
                        <p key={key} className="text-sm text-muted-foreground">
                            {label}: {key === "clock" ? words(held) : text(held)}
                        </p>
                    );
                const pick = (value: string) => onChange({ ...rules, [key]: value });
                if (key === "clock") return <ClockChoice key={key} held={held} onPick={pick} />;
                return (
                    <div key={key} className="flex max-w-full min-w-0 flex-col items-center gap-1">
                        <p className="text-sm text-muted-foreground">{label}</p>
                        <SegmentedControl
                            aria-label={label}
                            value={held}
                            onValueChange={pick}
                            options={(key === "strength"
                                ? ["easy", "medium", "hard"]
                                : option.values
                            ).map((value) => ({ value, label: text(value) }))}
                        />
                    </div>
                );
            })}
        </div>
    );
}
