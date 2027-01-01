"use client";

/**
 * The models Polar can answer with on this server: the model server (Ollama)
 * Polaris runs here, and the catalog's models with what suits this machine.
 * Read again every few seconds while something is under way, and slowly
 * otherwise; the reading stays on screen while the next one is taken.
 */

import { EngineCard } from "./engine-card";
import { Skeleton, settingType } from "@polaris/ui";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ServerModelsView } from "@/lib/polar/server-models/service";
import {
    LocalModelsInstall,
    type InstallShow
} from "@/components/polar/computers/local-models-install";
import {
    serverModelCatalogueAction,
    serverModelInstallAction,
    serverModelsAction
} from "./server-models-actions";

const BUSY_MS = 3_000;
const IDLE_MS = 30_000;

/** Whether a pull or the model server's start is under way. */
function busy(view: ServerModelsView | null): boolean {
    return Boolean(
        view?.jobs.some(
            (job) => job.step !== "failed" && job.step !== "done" && job.step !== "paused"
        )
    );
}

export function ServerModels({
    serverId,
    show,
    empty
}: {
    serverId: string;
    /** Which rows to list; every one by default (`LocalModelsInstall`). */
    show?: InstallShow;
    /** Drawn when `show` leaves no row. */
    empty?: ReactNode;
}) {
    const t = useTranslations("polar");
    const [view, setView] = useState<ServerModelsView | null>(null);
    const [failed, setFailed] = useState(false);
    const [tick, setTick] = useState(0);

    const read = useCallback(() => setTick((value) => value + 1), []);

    useEffect(() => {
        let live = true;
        serverModelsAction(serverId)
            .then((next) => {
                if (!live) return;
                setView(next);
                setFailed(next === null);
            })
            .catch(() => live && setFailed(true));
        return () => {
            live = false;
        };
    }, [serverId, tick]);

    useEffect(() => {
        const timer = setTimeout(read, busy(view) ? BUSY_MS : IDLE_MS);
        return () => clearTimeout(timer);
    }, [view, read]);

    return (
        <section
            className="flex min-w-0 flex-col gap-2"
            aria-label={t("localModels.studio.install.heading")}
        >
            <h2 className="text-sm font-medium">{t("localModels.studio.install.heading")}</h2>
            <p className={settingType.hint}>{t("localModels.studio.install.hint")}</p>
            {show === "available" ? null : <EngineCard serverId={serverId} />}
            {view ? (
                <LocalModelsInstall
                    id={`server-${serverId}`}
                    place="server"
                    install={view}
                    onAction={(action) => serverModelInstallAction(serverId, action)}
                    loadCatalogue={serverModelCatalogueAction}
                    onChanged={read}
                    show={show}
                    empty={empty}
                />
            ) : failed ? (
                <p className={settingType.hint}>{t("localModels.studio.install.unread")}</p>
            ) : (
                <Skeleton className="h-24 w-full" />
            )}
        </section>
    );
}
