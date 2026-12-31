"use client";

/** A real-time game's house rules, kept on this device. */

import { useArcadeT } from "../i18n";
import { useEffect, useState } from "react";
import { Select, Switch } from "@polaris/ui";
import type { LiveKind } from "../../lib/live/types";
import { liveOptions, parseLiveOptions } from "../../lib/live/options";
import type { HouseRules, RuleValue } from "../../lib/party/rules/options";

const key = (kind: LiveKind) => `polaris.arcade.live-rules.${kind}`;

/** Every number the bounded options offer, few enough to list. */
const STEPS: Record<string, readonly number[]> = {
    minutes: [1, 3, 5, 10, 15],
    bots: [0, 10, 20, 40, 60, 100],
    lives: [1, 2, 3, 5, 9]
};

export function useLiveRules(kind: LiveKind): [HouseRules, (next: HouseRules) => void] {
    const [rules, setRules] = useState<HouseRules>(() => parseLiveOptions(kind, {})!);
    useEffect(() => {
        try {
            const read = parseLiveOptions(
                kind,
                JSON.parse(localStorage.getItem(key(kind)) ?? "{}")
            );
            if (read) setRules(read);
        } catch {
            // A broken or blocked store leaves the standard rules
        }
    }, [kind]);
    const change = (next: HouseRules) => {
        setRules(next);
        try {
            localStorage.setItem(key(kind), JSON.stringify(next));
        } catch {
            // Kept for this visit only
        }
    };
    return [rules, change];
}

export function LiveOptions({
    kind,
    rules,
    onChange
}: {
    kind: LiveKind;
    rules: HouseRules;
    onChange: (rules: HouseRules) => void;
}) {
    const t = useArcadeT();
    const set = (name: string, value: RuleValue) => onChange({ ...rules, [name]: value });
    return (
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            {Object.entries(liveOptions(kind)).map(([name, option]) => {
                const label = t(`live.options.${name}` as never);
                if (option.type === "boolean")
                    return (
                        <label key={name} className="flex min-w-0 items-center gap-3 text-sm">
                            <Switch
                                checked={rules[name] === true}
                                onChange={(next) => set(name, next)}
                                aria-label={label}
                            />
                            <span className="min-w-0">{label}</span>
                        </label>
                    );
                const values =
                    option.type === "number"
                        ? STEPS[name]!.map((value) => ({
                              value: String(value),
                              label: String(value)
                          }))
                        : option.values.map((value) => ({
                              value,
                              label: t(`live.values.${value}` as never)
                          }));
                return (
                    <label key={name} className="flex min-w-0 flex-col gap-1 text-sm">
                        <span>{label}</span>
                        <Select
                            aria-label={label}
                            value={String(rules[name])}
                            onValueChange={(value) =>
                                set(name, option.type === "number" ? Number(value) : value)
                            }
                            options={values}
                        />
                    </label>
                );
            })}
        </div>
    );
}
