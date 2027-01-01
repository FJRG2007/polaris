"use client";

/** The issues screen's two views: one repository's or tracker's issues, and the
 *  GitHub project boards. */

import * as ui from "@polaris/ui";
import { IssuesView } from "./issues-view";
import { useEffect, useState } from "react";
import { ProjectsView } from "./projects-view";
import { readStored, writeStored } from "@/lib/polar/stored";
import { useTranslations } from "@/components/i18n/i18n-provider";

const VIEW_KEY = "polar.issues.view";
const VIEWS = {
    issues: "issues.title",
    pulls: "issues.pulls.title",
    projects: "issues.projects.title"
} as const;
type View = keyof typeof VIEWS;

export function IssuesScreen() {
    const t = useTranslations("polar");
    const [view, setView] = useState<View>("issues");
    useEffect(() => {
        const kept = readStored(VIEW_KEY);
        if (kept && Object.hasOwn(VIEWS, kept)) setView(kept as View);
    }, []);
    return (
        <>
            <div className="flex shrink-0 gap-1 px-3 pt-3">
                {(Object.keys(VIEWS) as View[]).map((each) => (
                    <ui.Button
                        key={each}
                        size="sm"
                        variant={view === each ? "outline" : "ghost"}
                        aria-pressed={view === each}
                        className="[@media(pointer:coarse)]:h-11"
                        onClick={() => {
                            setView(each);
                            writeStored(VIEW_KEY, each);
                        }}
                    >
                        {t(VIEWS[each])}
                    </ui.Button>
                ))}
            </div>
            {view === "projects" ? (
                <ProjectsView />
            ) : (
                <IssuesView key={view} kind={view === "pulls" ? "pull" : "issue"} />
            )}
        </>
    );
}
