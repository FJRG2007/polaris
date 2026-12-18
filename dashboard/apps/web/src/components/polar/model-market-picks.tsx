"use client";

/**
 * The hand-picked models for the place picked to run models on (a computer or
 * one of the deployment's servers), sized for it, each installed from here.
 * They used to be found under Local models; finding models happens in the
 * marketplace now, and Local models keeps what is already installed.
 *
 * Read again every few seconds while an install moves and slowly otherwise;
 * the reading stays on screen while the next one is taken.
 */

import { cn, settingType, Skeleton } from "@polaris/ui";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { LocalInstallView } from "@/lib/computers/computer-service";
import { LocalModelsInstall } from "@/components/polar/computers/local-models-install";
import {
    pickFactsTarget,
    targetKeyOf,
    type FactsTarget
} from "@/components/polar/model-market-facts";
import {
    listComputersAction,
    localInstallAction,
    modelCatalogueAction
} from "@/components/polar/computers/computer-actions";
import {
    serverModelCatalogueAction,
    serverModelInstallAction,
    serverModelsAction
} from "@/app/(app)/polar/settings/local-models/server-models-actions";

const BUSY_MS = 3_000;
const IDLE_MS = 30_000;

/** Whether an install or the runtime's start is under way. Pure. */
export function installBusy(view: LocalInstallView | null): boolean {
    return Boolean(
        view?.jobs.some(
            (job) => job.step !== "failed" && job.step !== "done" && job.step !== "paused"
        )
    );
}

/** One machine's install view, or null when it could not be read. */
async function readInstall(target: FactsTarget): Promise<LocalInstallView | null> {
    if (target.kind === "server") return serverModelsAction(target.id);
    const computers = await listComputersAction();
    return computers.find((computer) => computer.id === target.id)?.localModels?.install ?? null;
}

function MachinePicks({ target, name }: { target: FactsTarget; name: string }) {
    const t = useTranslations("modelMarket");
    const [view, setView] = useState<LocalInstallView | null>(null);
    const [failed, setFailed] = useState(false);
    const [tick, setTick] = useState(0);
    const read = useCallback(() => setTick((value) => value + 1), []);

    useEffect(() => {
        let live = true;
        readInstall(target)
            .then((next) => {
                if (!live) return;
                setView(next);
                setFailed(next === null);
            })
            .catch(() => live && setFailed(true));
        return () => {
            live = false;
        };
    }, [target, tick]);

    useEffect(() => {
        const timer = setTimeout(read, installBusy(view) ? BUSY_MS : IDLE_MS);
        return () => clearTimeout(timer);
    }, [view, read]);

    return (
        <section className="flex min-w-0 flex-col gap-2" aria-labelledby="market-picks">
            <div className="flex min-w-0 flex-col gap-1">
                <h3 id="market-picks" className={cn(settingType.body, "font-medium")}>
                    {t("picks.title", { place: name })}
                </h3>
                <p className={settingType.hint}>{t("picks.hint")}</p>
            </div>
            {view ? (
                <LocalModelsInstall
                    id={`picks-${target.kind}-${target.id}`}
                    place={target.kind}
                    install={view}
                    show="available"
                    empty={<p className={settingType.hint}>{t("picks.empty")}</p>}
                    onAction={(action) =>
                        target.kind === "server"
                            ? serverModelInstallAction(target.id, action)
                            : localInstallAction(target.id, action)
                    }
                    loadCatalogue={
                        target.kind === "server" ? serverModelCatalogueAction : modelCatalogueAction
                    }
                    onChanged={read}
                />
            ) : failed ? (
                <p className={settingType.hint}>{t("picks.unread", { place: name })}</p>
            ) : (
                <Skeleton className="h-24 w-full" />
            )}
        </section>
    );
}

export function LocalPicks({
    targetKey,
    targets: given
}: {
    /** The place picked for the estimates; the first ready one when none is. */
    targetKey: string | null;
    /** The places this person may install on, when the page has read them already. */
    targets: readonly FactsTarget[] | null;
}) {
    const t = useTranslations("modelMarket");
    const [read, setRead] = useState<FactsTarget[] | null>(null);
    const targets = given ?? read;

    useEffect(() => {
        if (given) return;
        let live = true;
        void fetch("/api/polar/marketplace/local?targets=1", { cache: "no-store" })
            .then(async (response) =>
                response.ok ? ((await response.json()) as { targets?: FactsTarget[] }) : null
            )
            .then((data) => live && setRead(data?.targets ?? []))
            .catch(() => live && setRead([]));
        return () => {
            live = false;
        };
    }, [given]);

    const target = targets ? pickFactsTarget(targets, targetKey) : null;
    if (!target || target.reason === "offline") return null;
    return (
        <MachinePicks
            key={targetKeyOf(target)}
            target={target}
            name={target.name ?? t("download.thisServer")}
        />
    );
}
