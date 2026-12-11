/**
 * What every Telemetry screen needs before it draws: that the reader may be
 * here, who they are, and whether "Create task" is something the server will
 * do for them - asked here with the same checks the actions make, so the
 * button is only offered when it works.
 */

import { requireUser, sessionCan } from "@/lib/session";
import { isAppInstalled } from "@/lib/apps/install-presence";
import { requireTelemetryReader } from "@/lib/telemetry/reader";
import { requireInstalledApp } from "@/lib/apps/require-installed";

export async function telemetryScreen(): Promise<{
    manages: boolean;
    viewer: { id: string; name: string };
    mayTask: boolean;
}> {
    const { manages } = await requireTelemetryReader();
    const user = await requireUser();
    await requireInstalledApp("telemetry", user);
    const [tasks, installed] = await Promise.all([
        sessionCan(user, "tasks.manage"),
        isAppInstalled("tasks")
    ]);
    return { manages, viewer: { id: user.id, name: user.name }, mayTask: tasks && installed };
}
