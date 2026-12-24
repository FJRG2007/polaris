/** VPN: the places this account can come out from, on a map, and its devices. */

import { PageHeader } from "@polaris/ui";
import { Chrome } from "../runtime/chrome";
import { VIEWER, ago, id } from "../fixtures/people";
import { defineScene, type SceneContext } from "../runtime/scene";
import { ConnectSection } from "@/app/(app)/vpn/connect";
import type { ConnectAnswer } from "@/app/(app)/vpn/connect-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";

const GIB = 1024 ** 3;

function answer(ctx: SceneContext): ConnectAnswer {
    const checked = new Date(ago(ctx.now, 20));
    const node = (
        n: number,
        name: string,
        country: string,
        city: string,
        latitude: number,
        longitude: number
    ): ConnectAnswer["nodes"][number] => ({
        id: id("vpn-node", n),
        name,
        exit: "direct",
        country,
        city,
        latitude,
        longitude,
        reachVerdict: null,
        reachCheckedAt: checked,
        browser: true,
        browserIssue: null
    });
    const device = (n: number, name: string, node: string, minutesAgo: number | null, gib: number) => ({
        id: id("vpn-device", n),
        name,
        lastHandshake: minutesAgo === null ? null : new Date(ago(ctx.now, minutesAgo)),
        received: String(Math.round(gib * GIB)),
        sent: String(Math.round((gib / 4) * GIB)),
        node: { name: node, exit: "direct" },
        user: { id: VIEWER.id, name: VIEWER.name, email: VIEWER.email }
    });
    return {
        nodes: [
            node(1, ctx.say("Home", "Casa"), "ES", "Madrid", 40.4168, -3.7038),
            node(2, ctx.say("Office", "Oficina"), "DE", "Frankfurt", 50.1109, 8.6821),
            node(3, "Edge US", "US", "New York", 40.7128, -74.006)
        ],
        devices: [
            device(1, ctx.say("Laptop", "Portátil"), ctx.say("Home", "Casa"), 4, 12.4),
            device(2, ctx.say("Phone", "Móvil"), ctx.say("Office", "Oficina"), 60 * 6, 3.1),
            device(3, "Tablet", "Edge US", null, 0.4)
        ],
        profiles: [],
        standing: "active",
        deviceLimit: 5,
        usedBytes: String(Math.round(15.9 * GIB)),
        dataLimitGb: 100
    };
}

/** The page `/vpn` draws, inside the header its layout gives it. */
function Vpn() {
    const t = useTranslations("vpn");
    return (
        <div className="mx-auto flex w-full max-w-5xl flex-col">
            <PageHeader title={t("page.title")} description={t("page.description")} />
            <ConnectSection isAdmin />
        </div>
    );
}

export const vpn = defineScene({
    id: "vpn",
    app: "vpn",
    path: "/vpn",
    actions: (ctx) => ({ connectAction: () => answer(ctx) }),
    render: () => (
        <Chrome>
            <Vpn />
        </Chrome>
    )
});
