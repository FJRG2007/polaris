"use client";

/**
 * Opening a check for somebody at the bar ("cuenta de barra"): typed by name
 * ("Paco", "the man in blue") or one tap on a free place at the counter. The
 * check opens with its first round, like a table's.
 */

import { useState } from "react";
import { HINT, TOUCH } from "./touch";
import { useHospitalityT } from "./i18n";
import { Button, Input, cn } from "@polaris/ui";
import { FormDialog, Field } from "./menu-screen";
import { barSpots, tabLabel } from "../model/bar-tabs";

export function BarTabDialog(props: { taken: readonly string[]; onClose: () => void; onDone: (label: string) => void }) {
    const t = useHospitalityT();
    const [name, setName] = useState("");
    const label = tabLabel(name);
    const spots = barSpots((n) => t("barTabs.spot", { n }), props.taken);
    return (
        <FormDialog
            title={t("barTabs.newTitle")}
            ready={label !== ""}
            submitLabel={t("barTabs.open")}
            onClose={props.onClose}
            submit={async () => props.onDone(label)}
        >
            <Field label={`${t("barTabs.name")} *`}>
                <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={t("barTabs.namePlaceholder")} autoFocus />
            </Field>
            <div className="flex min-w-0 flex-col gap-2">
                <span className={HINT}>{t("barTabs.spotsHint")}</span>
                <div className="flex min-w-0 flex-wrap gap-2">
                    {spots.map((spot) => (
                        <Button key={spot} type="button" className={cn(TOUCH, "min-w-0")} variant="outline" onClick={() => props.onDone(spot)}>
                            <span className="truncate" title={spot}>{spot}</span>
                        </Button>
                    ))}
                </div>
            </div>
        </FormDialog>
    );
}
