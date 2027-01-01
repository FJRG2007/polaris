"use client";

/** The host's house rules, still open to change while the table fills. */

import { useState } from "react";
import { Button } from "@polaris/ui";
import { useArcadeT } from "../../i18n";
import { RulesSetup } from "./rules-setup";
import type { Action, PartyKind } from "../../../lib/party/schema";
import { defaultRules } from "../../../lib/party/house-rules";
import type { HouseRules } from "../../../lib/party/rules/options";

export function LobbyRules({
    kind,
    rules,
    send
}: {
    kind: PartyKind;
    rules: HouseRules;
    send: (action: Action) => void | Promise<boolean>;
}) {
    const t = useArcadeT();
    const [open, setOpen] = useState(false);
    const change = (next: HouseRules) => void send({ type: "rules", rules: { ...next } });
    return (
        <div className="flex min-w-0 max-w-full flex-col items-center gap-2">
            <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
                {t("party.house.change")}
            </Button>
            {open && (
                <RulesSetup
                    kind={kind}
                    state={{
                        rules,
                        set: (key, value) => change({ ...rules, [key]: value }),
                        reset: () => change(defaultRules(kind))
                    }}
                />
            )}
        </div>
    );
}
