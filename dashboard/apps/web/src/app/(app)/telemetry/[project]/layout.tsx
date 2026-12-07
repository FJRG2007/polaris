/**
 * One telemetry project's frame (/telemetry/<project>/...): the heading, the
 * section rail and the section open under them.
 *
 * A layout rather than part of the page because the page is a different segment
 * for every section, and React draws a different segment as a different tree:
 * when the frame lived in the page, choosing a section threw away the heading,
 * the rail and what they had read, and drew them again from skeletons - the
 * rail shrank while its counts and its Releases and Environments entries were
 * read again, and the whole screen jumped twice for every click (BUG-0333). A
 * layout stays mounted while the reader moves between sections, so only the
 * section changes.
 */

import type { ReactNode } from "react";
import { ProjectShell } from "../telemetry-view";
import { telemetryScreen } from "../screen";

export const dynamic = "force-dynamic";

export default async function TelemetryProjectLayout({
    children,
    params
}: {
    children: ReactNode;
    params: Promise<{ project: string }>;
}) {
    const { viewer, mayTask } = await telemetryScreen();
    const { project } = await params;
    return (
        <div className="flex w-full min-w-0 flex-col gap-4">
            <ProjectShell projectId={decodeURIComponent(project)} viewer={viewer} mayTask={mayTask}>
                {children}
            </ProjectShell>
        </div>
    );
}
