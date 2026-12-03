/** Databases: every database you can open, the ones Polaris runs and the ones you saved. */

import { ago, id } from "../fixtures/people";
import { Chrome } from "../runtime/chrome";
import { PAGE_FILL, PageHeader, cn } from "@polaris/ui";
import { defineScene, type SceneContext } from "../runtime/scene";
import type { DataConnectionView } from "@/lib/data/connections";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { DatabasesView } from "@/app/(app)/databases/databases-view";

const NO_TLS: DataConnectionView["tls"] = {
    mode: "disable",
    trust: "system",
    authority: null,
    clientCertificate: null,
    legacy: false
};

function connections(ctx: SceneContext): DataConnectionView[] {
    const connection = (
        n: number,
        name: string,
        engine: DataConnectionView["engine"],
        where: string,
        minutes: number | null,
        more: Partial<DataConnectionView> = {}
    ): DataConnectionView => ({
        id: id("data-connection", n),
        name,
        engine,
        origin: "managed",
        managedDatabaseId: id("managed-database", n),
        where,
        database: null,
        username: null,
        readOnly: false,
        hasPassword: true,
        tls: NO_TLS,
        host: null,
        port: null,
        tunnel: null,
        note: null,
        unreachable: false,
        lastUsedAt: minutes === null ? null : ago(ctx.now, minutes),
        createdAt: ago(ctx.now, 60 * 24 * 40),
        ...more
    });
    return [
        connection(1, "shop-db", "postgres", "shop / production", 8),
        connection(2, "shop-cache", "redis", "shop / production", 95),
        connection(3, "wiki-db", "mariadb", ctx.say("team / wiki", "equipo / wiki"), 1440),
        connection(4, "analytics", "postgres", "db.example.com:5432", 4320, {
            origin: "saved",
            managedDatabaseId: null,
            database: "analytics",
            username: "reader",
            readOnly: true,
            host: "db.example.com",
            port: 5432,
            tls: { ...NO_TLS, mode: "verify-full" }
        }),
        connection(5, "events", "mongo", "shop / staging", null)
    ];
}

/** The page `/databases` draws. */
function Databases() {
    const t = useTranslations("databases");
    return (
        <div className={cn(PAGE_FILL, "flex flex-col")}>
            <PageHeader title={t("page.title")} description={t("page.description")} />
            <DatabasesView />
        </div>
    );
}

export const databases = defineScene({
    id: "databases",
    path: "/databases",
    actions: (ctx) => ({
        listDatabasesAction: () => ({ connections: connections(ctx) })
    }),
    render: () => (
        <Chrome>
            <Databases />
        </Chrome>
    )
});
