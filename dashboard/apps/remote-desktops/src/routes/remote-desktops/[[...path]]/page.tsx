/**
 * Remote desktops: `/remote-desktops` is My computers (every computer, with
 * the tools to add and share them, for the app's administrators),
 * `/remote-desktops/connect/<id>` one computer over the whole window and
 * `/remote-desktops/activity` the connection log and `/remote-desktops/networks`
 * the network paths computers are reached through. The server checks who is
 * asking and hands over the frame; the screens read their data in the browser,
 * so the page is on screen before any request has left.
 */

import { host } from "@polaris/app-host";
import { notFound } from "next/navigation";
import { currentShelf } from "../../../lib/access";
import { own } from "../../../lib/own-permission";
import { SessionScreen } from "../../../screens/session-screen";
import { ActivityScreen } from "../../../screens/activity-screen";
import { NetworksScreen } from "../../../screens/networks-screen";
import { ComputersScreen } from "../../../screens/computers-screen";
import { supportEnabled } from "../../../lib/support";
import { UnattendedScreen } from "../../../screens/unattended-screen";
import { HelpScreen, HelpUnavailable } from "../../../screens/help-screen";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether this person may give help here, and why not; the server checks again on every action. */
async function helpAccess(user: Awaited<ReturnType<typeof host.session.requireUser>>) {
    const [on, may] = await Promise.all([
        supportEnabled(),
        host.session.sessionCan(user, own("remote-desktops.help"))
    ]);
    return !on ? ("off" as const) : !may ? ("notHelper" as const) : ("ok" as const);
}

export default async function RemoteDesktopsPage({
    params
}: {
    params: Promise<Record<string, string | string[]>>;
}) {
    const [user, raw] = await Promise.all([
        host.session.requirePermission(own("remote-desktops.use")),
        params.then((all) => all.path)
    ]);
    const path = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
    if (path.length === 0) {
        const [shelf, support] = await Promise.all([currentShelf(user), helpAccess(user)]);
        return <ComputersScreen manager={shelf.manager} help={support} />;
    }
    if (path.length === 2 && path[0] === "connect" && UUID.test(path[1] ?? ""))
        return <SessionScreen computerId={path[1]!} />;
    if (path.length === 1 && path[0] === "help") {
        const access = await helpAccess(user);
        return access === "ok" ? <HelpScreen /> : <HelpUnavailable reason={access} />;
    }
    if (path.length === 1 && path[0] === "unattended") return <UnattendedScreen />;
    if (path.length === 1 && path[0] === "networks") return <NetworksScreen />;
    if (path.length === 1 && path[0] === "activity") {
        // The log of the open workspace, for those who manage its computers.
        if (!(await currentShelf(user)).manager) notFound();
        return <ActivityScreen />;
    }
    notFound();
}
