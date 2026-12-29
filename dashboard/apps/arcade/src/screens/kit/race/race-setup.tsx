"use client";

/** The house rules of a race game, chosen before it is opened: one list built
 *  from what the game declares. */

import { useArcadeT } from "../../i18n";
import { Button, Switch } from "@polaris/ui";
import { RACES } from "../../../lib/party/race/rules";
import type { RaceKind } from "../../../lib/party/race/types";
import type { HouseRules, RuleValue } from "../../../lib/party/rules/options";

export function RaceSetup({
    kind,
    rules,
    onChange
}: {
    kind: RaceKind;
    rules: HouseRules;
    onChange: (rules: HouseRules) => void;
}) {
    const t = useArcadeT();
    const set = (key: string, value: RuleValue) => onChange({ ...rules, [key]: value });
    return (
        <section
            aria-label={t("party.race.houseRules")}
            className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-4"
        >
            <h2 className="font-medium">{t("party.race.houseRules")}</h2>
            {Object.entries(RACES[kind].options).map(([key, option]) => {
                const label = t(`party.race.options.${key}` as never);
                if (option.type === "boolean")
                    return (
                        <label key={key} className="flex min-w-0 items-center gap-3 text-sm">
                            <Switch
                                checked={rules[key] === true}
                                onChange={(next) => set(key, next)}
                                aria-label={label}
                            />
                            <span className="min-w-0 break-words">{label}</span>
                        </label>
                    );
                if (option.type !== "choice") return null;
                return (
                    <div key={key} className="flex min-w-0 flex-col gap-1 text-sm">
                        <span>{label}</span>
                        <div role="group" aria-label={label} className="flex min-w-0 flex-wrap gap-1">
                            {[...option.values].sort().map((value) => (
                                <Button
                                    key={value}
                                    size="sm"
                                    variant={value === rules[key] ? "primary" : "outline"}
                                    aria-pressed={value === rules[key]}
                                    onClick={() => set(key, value)}
                                >
                                    {key === "players" ? value : t(`party.race.values.${value}` as never)}
                                </Button>
                            ))}
                        </div>
                    </div>
                );
            })}
        </section>
    );
}
