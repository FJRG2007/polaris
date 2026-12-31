"use client";

/** What a match is played by, read only, for everyone in it. */

import { useRuleText } from "./rules-setup";
import { useArcadeT } from "../../i18n";
import type { PartyKind } from "../../../lib/party/schema";
import { changedRules } from "../../../lib/party/house-rules";
import type { HouseRules } from "../../../lib/party/rules/options";

export function RulesSummary({ kind, rules }: { kind: PartyKind; rules: HouseRules }) {
    const t = useArcadeT();
    const text = useRuleText(kind);
    const changed = changedRules(kind, rules);
    if (!changed.length)
        return <p className="text-sm text-muted-foreground">{t("party.house.standard")}</p>;
    return (
        <div className="flex min-w-0 max-w-full flex-col items-center gap-1 text-sm">
            <p className="text-muted-foreground">{t("party.house.title")}</p>
            <ul className="flex max-w-full flex-wrap justify-center gap-2">
                {changed.map((key) => (
                    <li key={key} className="min-w-0 break-words rounded-full bg-muted px-3 py-1">
                        {t("party.house.entry", {
                            label: text.label(key),
                            value: text.value(key, rules[key]!)
                        })}
                    </li>
                ))}
            </ul>
        </div>
    );
}
