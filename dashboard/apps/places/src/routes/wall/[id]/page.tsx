/**
 * A wall panel full screen, for somebody signed in who reads the house. Core
 * draws this outside the app's layout (`app/wall`), so the tablet shows the
 * cards and nothing else.
 */

import { notFound } from "next/navigation";
import { addressesFor } from "../../../lib/cameras";
import { markLiveRefused, mayAt } from "../../../lib/limit";
import { markPanelOpened, panelContents } from "../../../lib/panels";
import { requireHomeUser } from "../../../lib/access";
import { PanelWall } from "../../../screens/panels/panel-wall";

export const dynamic = "force-dynamic";

export default async function WallPanelPage({
    params
}: {
    params: Promise<Record<string, string | string[]>>;
}) {
    const { id } = await params;
    if (typeof id !== "string") notFound();
    const { user, install, canControl, canManage } = await requireHomeUser("home.read");
    if (!(await mayAt(user.id, "view", { panel: id }))) notFound();
    const contents = await panelContents(install.id, id).catch(() => null);
    if (!contents) notFound();
    // The panels table says when a wall last opened it. Never in the way of the wall.
    await markPanelOpened(install.id, contents.panel.id).catch(() => undefined);
    return (
        <PanelWall
            id={contents.panel.id}
            name={contents.panel.name}
            style={contents.panel.style}
            weatherUrl={`/api/home/panels/${encodeURIComponent(contents.panel.id)}/weather`}
            roomLabels={contents.roomLabels}
            placeId={contents.panel.placeId}
            cards={contents.panel.cards}
            devices={contents.devices}
            rooms={contents.rooms}
            cameras={await markLiveRefused(user.id, addressesFor(contents.cameras, canManage))}
            automations={contents.automations}
            access={{ kind: "session", canControl, canRun: canManage }}
        />
    );
}
