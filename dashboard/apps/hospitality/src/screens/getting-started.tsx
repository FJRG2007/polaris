"use client";

/**
 * "Getting started" on the Hospitality home, for a manager: what the venue
 * still needs before a service, each line opening the page that sets it up.
 * The last known list shows at once (session cache) and is refreshed in the
 * background; it goes away once every step is done, or when hidden for the
 * venue on this browser.
 */

import { setupComplete, setupDismissKey, setupItems, type SetupFacts, type SetupItem } from "../model/getting-started";
import { readGettingStartedAction } from "../actions/getting-started";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { HINT, TOUCH_ROW } from "./touch";
import { Check, ChevronRight, Circle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, cn } from "@polaris/ui";
import Link from "next/link";

function readHidden(venueId: string): boolean {
    try {
        return window.localStorage.getItem(setupDismissKey(venueId)) === "1";
    } catch {
        return false;
    }
}

export function GettingStarted(props: { venueId: string; onEditFloor: () => void }) {
    const { venueId, onEditFloor } = props;
    const t = useHospitalityT();
    const cacheKey = `gettingStarted.${venueId}`;
    const [facts, setFacts] = useState<SetupFacts | null>(() => readCache<SetupFacts>(cacheKey));
    const [hidden, setHidden] = useState(() => readHidden(venueId));

    useEffect(() => {
        setHidden(readHidden(venueId));
        setFacts(readCache<SetupFacts>(`gettingStarted.${venueId}`));
        if (readHidden(venueId)) return;
        let live = true;
        unwrap(() => readGettingStartedAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => {
                if (!live) return;
                setFacts(answer.facts);
                writeCache(`gettingStarted.${venueId}`, answer.facts);
            })
            // The list is a help, not the floor: when it cannot be read the floor still works, so it stays away.
            .catch(() => undefined);
        return () => { live = false; };
    }, [venueId, t]);

    if (hidden || !facts) return null;
    const items = setupItems(facts);
    if (setupComplete(items)) return null;
    const done = items.filter((item) => item.done).length;

    const hide = () => {
        setHidden(true);
        try {
            window.localStorage.setItem(setupDismissKey(venueId), "1");
        } catch {
            // Private windows and full storage: it is hidden until the page reloads.
        }
    };

    return (
        <section className="flex min-w-0 shrink-0 flex-col gap-2 rounded-lg border border-border bg-background p-3" aria-labelledby="hospitality-getting-started">
            <div className="flex min-w-0 flex-wrap items-start gap-2">
                <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-0.5">
                    <h2 id="hospitality-getting-started" className="text-sm font-semibold">{t("gettingStarted.title")}</h2>
                    <p className={HINT}>{t("gettingStarted.progress", { done, total: items.length })}</p>
                </div>
                <Button variant="ghost" size="sm" onClick={hide} aria-label={t("gettingStarted.hide")} title={t("gettingStarted.hide")}>
                    <X aria-hidden />
                </Button>
            </div>
            <ul className="grid min-w-0 gap-1 sm:grid-cols-2 xl:grid-cols-3">
                {items.map((item) => (
                    <li className="min-w-0" key={item.step}>
                        <StepLink item={item} label={t(`gettingStarted.steps.${item.step}`)} doneLabel={t("gettingStarted.done")} onEditFloor={onEditFloor} />
                    </li>
                ))}
            </ul>
        </section>
    );
}

function StepLink(props: { item: SetupItem; label: string; doneLabel: string; onEditFloor: () => void }) {
    const { item } = props;
    const className = cn(TOUCH_ROW, "flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 text-start text-sm hover:bg-muted/60", item.done && "text-muted-foreground");
    const body = (
        <>
            {item.done ? <Check className="size-4 shrink-0 text-success-ink" aria-hidden /> : <Circle className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
            <span className={cn("min-w-0 flex-1 truncate", item.done && "line-through")} title={props.label}>{props.label}</span>
            {item.done ? <span className="sr-only">{props.doneLabel}</span> : <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
        </>
    );
    return "href" in item.target
        ? <Link className={className} href={item.target.href}>{body}</Link>
        : <button type="button" className={className} onClick={props.onEditFloor}>{body}</button>;
}
