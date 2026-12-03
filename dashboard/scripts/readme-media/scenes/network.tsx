/** Network: tunnels that bring a service at home out through a public server. */

import { PageHeader } from "@polaris/ui";
import { ago, id } from "../fixtures/people";
import { Chrome } from "../runtime/chrome";
import { defineScene, type SceneContext } from "../runtime/scene";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { TunnelsView } from "@/app/(app)/network/tunnels/tunnels-view";
import type { TunnelStatus, TunnelView } from "@/lib/deploy/wireguard/tunnel-service";

const EDGE = { id: id("server", 2), name: "edge-01" };

function tunnels(ctx: SceneContext): TunnelView[] {
    const tunnel = (
        n: number,
        hostname: string,
        port: number,
        service: TunnelView["service"],
        paused = false
    ): TunnelView => ({
        id: id("tunnel", n),
        hostname,
        listenPort: port,
        paused,
        publicServer: EDGE,
        service,
        endpointHost: "203.0.113.24",
        createdAt: ago(ctx.now, 60 * 24 * (10 * n))
    });
    const home = ctx.say("home-server", "servidor-casa");
    return [
        tunnel(1, "shop.example.com", 51820, {
            id: id("application", 1),
            name: "web",
            project: "shop",
            server: home
        }),
        tunnel(2, "wiki.example.com", 51821, {
            id: id("application", 2),
            name: "wiki",
            project: ctx.say("team", "equipo"),
            server: home
        }),
        tunnel(
            3,
            "photos.example.com",
            51822,
            { id: id("application", 3), name: "photos", project: ctx.say("family", "familia"), server: home },
            true
        )
    ];
}

function statuses(ctx: SceneContext): Record<string, TunnelStatus> {
    const seconds = Math.floor(ctx.now / 1000);
    return {
        [id("tunnel", 1)]: { health: "up", lastHandshake: seconds - 40, rxBytes: 4_812_000_000, txBytes: 19_240_000_000 },
        [id("tunnel", 2)]: { health: "up", lastHandshake: seconds - 95, rxBytes: 612_000_000, txBytes: 1_930_000_000 },
        [id("tunnel", 3)]: { health: "paused", lastHandshake: 0, rxBytes: 0, txBytes: 0 }
    };
}

/** The page `/network/tunnels` draws. */
function Tunnels({ list }: { list: TunnelView[] }) {
    const t = useTranslations("tunnels");
    return (
        <>
            <PageHeader title={t("page.title")} description={t("page.description")} />
            <TunnelsView tunnels={list} />
        </>
    );
}

export const network = defineScene({
    id: "network",
    path: "/network/tunnels",
    actions: (ctx) => ({
        tunnelStatusesAction: () => ({ statuses: statuses(ctx) })
    }),
    render: (ctx) => (
        <Chrome>
            <Tunnels list={tunnels(ctx)} />
        </Chrome>
    )
});
