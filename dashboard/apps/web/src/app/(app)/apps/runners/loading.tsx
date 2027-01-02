"use client";

/**
 * What every Runners screen shows while the server answers: its frame, and what
 * this tab last showed on it. One file, because this boundary also covers
 * arriving at any screen below it from another app.
 */

import Link from "next/link";
import { useKept } from "./kept";
import { RunList } from "./run-list";
import type { FrontRepo } from "./front";
import type { ComponentProps } from "react";
import { PageHeader } from "@polaris/ui";
import { RowsWaiting } from "./waiting";
import { RunsView } from "./runs/runs-view";
import { RunnersView } from "./runners-view";
import { FrontHead, FrontView } from "./front-view";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "@/components/i18n/i18n-provider";

export default function RunnersLoading() {
    const path = usePathname();
    if (path === "/apps/runners") return <Front />;
    if (path === "/apps/runners/pools") return <Pools />;
    if (path === "/apps/runners/runs") return <Runs />;
    if (path === "/apps/runners/activity") return <Activity />;
    return <RowsWaiting />;
}

function Front() {
    const repos = useKept<FrontRepo[]>("front");
    const asked = useSearchParams();
    if (repos) return <FrontView repos={repos} asked={{ q: asked.get("q"), page: asked.get("page") }} />;
    return (
        <>
            <FrontHead />
            <RowsWaiting />
        </>
    );
}

function Pools() {
    const kept = useKept<Pick<ComponentProps<typeof RunnersView>, "pools" | "local">>("pools");
    return (
        <>
            <FrontHead />
            {kept ? <RunnersView {...kept} accessNotice={null} /> : <RowsWaiting />}
        </>
    );
}

function Runs() {
    const t = useTranslations("runners");
    const kept = useKept<ComponentProps<typeof RunsView>>("runs");
    return (
        <>
            <PageHeader title={t("runs.title")} description={t("runs.description")} />
            {kept ? <RunsView {...kept} /> : <RowsWaiting />}
        </>
    );
}

function Activity() {
    const t = useTranslations("runners");
    const repos = useKept<string[]>("activity");
    return (
        <>
            <Link href="/apps/runners" className="text-xs underline">
                {t("page.title")}
            </Link>
            <PageHeader title={t("view.list.allRuns")} />
            {repos ? <RunList repos={repos} /> : <RowsWaiting />}
        </>
    );
}
