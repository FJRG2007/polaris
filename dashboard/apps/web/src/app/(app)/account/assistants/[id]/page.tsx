/**
 * One connected assistant (/account/assistants/<id>): what it is, what it may
 * do, which databases it reaches and where it may connect from - the page an
 * API key has, for a connection made by signing in from an app.
 *
 * The grant is read from this account's own list rather than by id alone, so
 * an address naming somebody else's connection is a page that does not exist.
 * The heading is drawn at once; only the form waits on the database.
 */

import { Suspense } from "react";
import { z } from "zod";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { resolveEnforcedRules } from "@polaris/auth";
import { rulesAreEmpty } from "@/lib/network-rules";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";
import { BackToList, ConnectionForm } from "../connection-form";
import { abilitiesFor, connectedAppRows, databasesFor } from "../connected-app-rows";
import { Card, CardBody, Skeleton } from "@polaris/ui";

export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();

async function ConnectionSection({
    id,
    userId,
    isAdmin
}: {
    id: string;
    userId: string;
    isAdmin: boolean;
}) {
    const [rows, enforced] = await Promise.all([
        connectedAppRows(userId, isAdmin),
        resolveEnforcedRules(userId)
    ]);
    const app = rows.find((row) => row.id === id);
    if (!app) notFound();
    const [databases, abilities] = await Promise.all([
        databasesFor(userId, [app]),
        abilitiesFor([app])
    ]);
    return (
        <ConnectionForm
            app={app}
            databases={databases}
            abilities={abilities}
            restricted={!rulesAreEmpty(enforced)}
            canExcept={isAdmin}
        />
    );
}

/** The shape of the form while it is read: one block per section. */
function ConnectionSkeleton({ label }: { label: string }) {
    return (
        <div aria-busy="true" aria-label={label} className="flex flex-col gap-4">
            {[0, 1, 2].map((block) => (
                <Card key={block}>
                    <CardBody className="flex flex-col gap-3">
                        <Skeleton className="h-4 w-32" />
                        <Skeleton className="h-3 w-full max-w-sm" />
                        <Skeleton className="h-9 w-full" />
                    </CardBody>
                </Card>
            ))}
        </div>
    );
}

export default async function ConnectionPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    if (!idSchema.safeParse(id).success) notFound();
    const user = await requireUser();
    const t = await getTranslations("mcp");

    return (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            <Messages namespaces={["mcp"]}>
                <BackToList />
                <Suspense fallback={<ConnectionSkeleton label={t("connectedApps.loading")} />}>
                    <ConnectionSection id={id} userId={user.id} isAdmin={user.isAdmin} />
                </Suspense>
            </Messages>
        </div>
    );
}
