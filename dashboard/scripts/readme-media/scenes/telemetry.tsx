/** Telemetry: every project reporting in, and which of them has something failing now. */

import { Chrome } from "../runtime/chrome";
import { ago, id } from "../fixtures/people";
import { defineScene, type SceneContext } from "../runtime/scene";
import type { GridProject } from "@/app/(app)/telemetry/projects-grid";
import { ProjectsHome } from "@/app/(app)/telemetry/telemetry-view";
import { useTranslations } from "@/components/i18n/i18n-provider";

function projects(ctx: SceneContext): GridProject[] {
    const project = (
        n: number,
        name: string,
        platform: string | null,
        openIssues: number,
        minutesAgo: number | null,
        more: Partial<GridProject> = {}
    ): GridProject => ({
        id: id("telemetry-project", n),
        number: n,
        name,
        slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        platform,
        publicKey: `fixture-key-${n}`,
        enabled: true,
        system: false,
        retentionDays: 30,
        deployProjectId: null,
        orgId: null,
        shared: false,
        access: "owner",
        openIssues,
        lastSeen: minutesAgo === null ? null : ago(ctx.now, minutesAgo),
        rules: {
            reporters: "anywhere",
            allowedCidrs: [],
            allowedUserAgents: [],
            deniedUserAgents: [],
            requireSecret: false,
            hasSecret: false,
            secretTail: null
        },
        refused: { count: 0, at: null, ip: null, agent: null, reason: null },
        dsn: `https://polaris.example.com/api/telemetry/${n}`,
        ...more
    });
    return [
        project(1, "Polaris", "node", 2, 14, { system: true }),
        project(2, ctx.say("Storefront", "Tienda"), "javascript", 5, 3),
        project(3, "Checkout API", "python", 1, 42),
        project(4, ctx.say("Mobile app", "App móvil"), "android", 0, 180),
        project(5, ctx.say("Billing worker", "Worker de cobros"), "go", 0, 60 * 26),
        project(6, ctx.say("Docs site", "Web de documentación"), null, 0, null, {
            enabled: false
        })
    ];
}

/** The page `/telemetry` draws. */
function Telemetry() {
    const t = useTranslations("telemetry");
    return (
        <div className="flex w-full min-w-0 flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">{t("page.title")}</h1>
                <p className="text-sm text-muted-foreground">{t("page.description")}</p>
            </div>
            <ProjectsHome mayCreate />
        </div>
    );
}

export const telemetry = defineScene({
    id: "telemetry",
    app: "telemetry",
    path: "/telemetry",
    actions: (ctx) => ({
        projectsPageAction: () => ({ data: { next: null, items: projects(ctx) } })
    }),
    render: () => (
        <Chrome>
            <Telemetry />
        </Chrome>
    )
});
