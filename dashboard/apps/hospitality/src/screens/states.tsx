"use client";

/**
 * The two states every hospitality screen can land in before it has data: the venue is not set up
 * yet, or the first load failed. Each says what is wrong and offers the way forward.
 */

import Link from "next/link";
import { useState } from "react";
import { unwrap, useHospitalityT } from "./i18n";
import { TOUCH } from "./touch";
import { seedSampleAction } from "../actions/catalog";
import { useDetectedCountry } from "./format";
import { Button, EmptyState, useToast } from "@polaris/ui";

/**
 * Where a screen lands before the venue is set up. With `onReady` a manager
 * starts it right here, as Square opens its setup guide on first sign-in: one
 * tap gives a sample menu and an eight-table floor, and the screen reloads into
 * a working bar. Without it, the way to the Menu tab.
 */
export function NoVenue({ manager, onReady }: { manager: boolean; onReady?: () => void }) {
    const t = useHospitalityT();
    if (manager && onReady) return <SetupStart onReady={onReady} />;
    return (
        <EmptyState
            title={t("service.noFloor")}
            description={manager ? t("service.noFloorHint") : t("service.noFloorAsk")}
            action={manager ? <Button asChild className={TOUCH}><Link href="/hospitality/menu">{t("service.setUp")}</Link></Button> : undefined}
        />
    );
}

/** The first-run offer: start from the sample (then change anything), or from an empty menu with the floor ready. */
export function SetupStart({ onReady }: { onReady: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const detected = useDetectedCountry();
    const [seeding, setSeeding] = useState(false);
    const seed = (empty: boolean) => {
        setSeeding(true);
        unwrap(() => seedSampleAction({ country: detected, empty }), t("errors.saveFailed"))
            .then(onReady)
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setSeeding(false));
    };
    return (
        <EmptyState
            title={t("setup.title")}
            description={t("setup.description")}
            action={
                <div className="flex min-w-0 flex-wrap justify-center gap-2">
                    <Button size="lg" className={TOUCH} onClick={() => seed(false)} disabled={seeding} data-primary-action>
                        {t("setup.start")}
                    </Button>
                    <Button size="lg" variant="outline" className={TOUCH} onClick={() => seed(true)} disabled={seeding}>
                        {t("setup.empty")}
                    </Button>
                </div>
            }
        />
    );
}

/** A first load that failed: the reason and a retry, instead of a skeleton that never ends. */
export function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
    const t = useHospitalityT();
    return (
        <EmptyState
            title={t("errors.loadFailed")}
            description={message}
            action={<Button variant="outline" className={TOUCH} onClick={onRetry}>{t("actions.retry")}</Button>}
        />
    );
}
