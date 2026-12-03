/** Backups: what is protected, how often, and where each copy is kept. */

import { PageHeader } from "@polaris/ui";
import { ago, id } from "../fixtures/people";
import { Chrome } from "../runtime/chrome";
import { defineScene, type SceneContext } from "../runtime/scene";
import { BackupsView } from "@/app/(app)/backups/backups-view";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { BackupOverview, ResourceRow } from "@/app/(app)/backups/types";

const GB = 1024 ** 3;
const NIGHTLY = id("backup-plan", 1);
const HOURLY = id("backup-plan", 2);

function overview(ctx: SceneContext): BackupOverview {
    const offsite = ctx.say("Offsite storage", "Almacenamiento externo");
    const disk = ctx.say("This machine", "Esta máquina");
    return {
        summary: {
            protectedCount: 5,
            copyCount: 184,
            storedBytes: 92 * GB,
            failedRecently: 1,
            destinationsDown: 0
        },
        plans: [
            {
                id: NIGHTLY,
                name: ctx.say("Nightly", "Cada noche"),
                every: "daily",
                keepLast: 14,
                keepDays: 30,
                maxBytes: 0,
                notifyOnFailure: true,
                destinationIds: [id("backup-destination", 1), id("backup-destination", 2)],
                destinationNames: [disk, offsite],
                usedBy: 3,
                shared: false
            },
            {
                id: HOURLY,
                name: ctx.say("Every hour", "Cada hora"),
                every: "hourly",
                keepLast: 48,
                keepDays: 7,
                maxBytes: 0,
                notifyOnFailure: true,
                destinationIds: [id("backup-destination", 2)],
                destinationNames: [offsite],
                usedBy: 2,
                shared: false
            }
        ],
        destinations: [
            {
                id: id("backup-destination", 1),
                name: disk,
                kind: "local",
                basePath: "/var/lib/polaris/backups",
                isDefault: false,
                status: "active",
                lastError: null,
                lastCheckedAt: ago(ctx.now, 30),
                via: null,
                viaKind: null,
                copyCount: 70,
                movableCount: 70,
                usedByPlans: 1,
                storedBytes: 31 * GB
            },
            {
                id: id("backup-destination", 2),
                name: offsite,
                kind: "connection",
                basePath: "polaris-backups",
                isDefault: true,
                status: "active",
                lastError: null,
                lastCheckedAt: ago(ctx.now, 12),
                via: "S3",
                viaKind: "s3",
                copyCount: 114,
                movableCount: 114,
                usedByPlans: 2,
                storedBytes: 61 * GB
            }
        ]
    };
}

function resources(ctx: SceneContext): ResourceRow[] {
    const row = (
        n: number,
        kind: string,
        kindLabel: string,
        name: string,
        plan: "nightly" | "hourly",
        minutes: number,
        gb: number,
        more: Partial<ResourceRow> = {}
    ): ResourceRow => ({
        id: id("backup-resource", n),
        kind,
        kindLabel,
        name,
        status: "active",
        planId: plan === "nightly" ? NIGHTLY : HOURLY,
        planName: plan === "nightly" ? ctx.say("Nightly", "Cada noche") : ctx.say("Every hour", "Cada hora"),
        lastBackupAt: ago(ctx.now, minutes),
        lastStatus: "succeeded",
        lastError: null,
        nextDueAt: new Date(ctx.now + (plan === "nightly" ? 9 * 60 : 60 - minutes) * 60_000).toISOString(),
        copyCount: plan === "nightly" ? 14 : 48,
        sizeBytes: Math.round(gb * GB),
        destinations: plan === "nightly" ? [ctx.say("This machine", "Esta máquina"), ctx.say("Offsite storage", "Almacenamiento externo")] : [ctx.say("Offsite storage", "Almacenamiento externo")],
        canRestore: true,
        ...more
    });
    const database = ctx.say("Database", "Base de datos");
    const volume = ctx.say("Volume", "Volumen");
    return [
        row(1, "polaris-database", ctx.say("Polaris", "Polaris"), "Polaris", "hourly", 14, 2.4),
        row(2, "managed-database", database, "shop-db", "hourly", 22, 6.8),
        row(3, "deploy-volume", volume, "shop / uploads", "nightly", 15 * 60, 41),
        row(4, "deploy-volume", volume, "wiki / data", "nightly", 15 * 60, 3.1, {
            lastStatus: "failed",
            lastError: ctx.say("The volume was busy; it is tried again tonight.", "El volumen estaba ocupado; se reintenta esta noche.")
        }),
        row(5, "mail-server", ctx.say("Mail server", "Servidor de correo"), ctx.say("Mail", "Correo"), "nightly", 15 * 60, 12)
    ];
}

/** The page `/backups` draws. */
function Backups() {
    const t = useTranslations("backups");
    return (
        <div className="mx-auto flex w-full max-w-6xl flex-col">
            <PageHeader title={t("page.title")} description={t("page.description")} />
            <BackupsView />
        </div>
    );
}

export const backups = defineScene({
    id: "backups",
    path: "/backups",
    api: (ctx) => ({
        "GET /api/backups/overview": () => overview(ctx),
        "GET /api/backups/resources": () => ({ rows: resources(ctx), nextCursor: null, total: 5 })
    }),
    render: () => (
        <Chrome>
            <Backups />
        </Chrome>
    )
});
