/** Remote desktops: the office's computers, filed in groups, one press from a session. */

import { Chrome } from "../runtime/chrome";
import { ago, id } from "../fixtures/people";
import { defineScene, type SceneContext } from "../runtime/scene";
import type { ComputerCard } from "../../../apps/remote-desktops/src/model/computers";
import type { GroupView } from "../../../apps/remote-desktops/src/model/groups";
import { ComputersScreen } from "../../../apps/remote-desktops/src/screens/computers-screen";

function groups(ctx: SceneContext): GroupView[] {
    return [
        { id: id("rd-group", 1), name: ctx.say("Office", "Oficina"), parentId: null, count: 4 },
        { id: id("rd-group", 2), name: ctx.say("Servers", "Servidores"), parentId: null, count: 2 }
    ];
}

function computers(ctx: SceneContext): ComputerCard[] {
    const computer = (
        n: number,
        name: string,
        protocol: ComputerCard["protocol"],
        description: string,
        group: number | null,
        address: string,
        usedMinutesAgo: number | null,
        reach: ComputerCard["reach"] = "reachable"
    ): ComputerCard => ({
        id: id("rd-computer", n),
        name,
        protocol,
        description,
        storedSignIn: protocol !== "ssh",
        lastUsedAt: usedMinutesAgo === null ? null : ago(ctx.now, usedMinutesAgo),
        address,
        via: null,
        reach,
        reachCheckedAt: ago(ctx.now, 3),
        groupId: group === null ? null : id("rd-group", group)
    });
    return [
        computer(1, "FRONTDESK-01", "rdp", ctx.say("Reception", "Recepción"), 1, "10.20.0.31", 25),
        computer(2, "DESIGN-WS", "rdp", ctx.say("Design workstation", "Puesto de diseño"), 1, "10.20.0.42", 60 * 3),
        computer(3, "accounts-pc", "rdp", ctx.say("Accounting", "Contabilidad"), 1, "10.20.0.48", 60 * 26),
        computer(4, "studio-mac", "vnc", ctx.say("Video editing", "Edición de vídeo"), 1, "10.20.0.55", 60 * 50),
        computer(5, "nas", "ssh", ctx.say("File server", "Servidor de archivos"), 2, "10.20.0.20", 12),
        computer(6, "backup-01", "ssh", ctx.say("Nightly backups", "Copias nocturnas"), 2, "10.20.0.21", null)
    ];
}

export const remoteDesktops = defineScene({
    id: "remote-desktops",
    app: "remote-desktops",
    path: "/remote-desktops",
    actions: (ctx) => ({
        listComputersAction: () => ({ ok: true, computers: computers(ctx), manager: true, next: null }),
        listGroupsAction: () => ({ ok: true, groups: groups(ctx), ungrouped: 0, total: 6 })
    }),
    // The page `/remote-desktops` draws: the app's own list.
    render: () => (
        <Chrome>
            <ComputersScreen manager />
        </Chrome>
    )
});
