/**
 * One app (/account/api-keys/apps/<id>): its keys, how to call it, one real
 * request to try it, what it used, and its settings. Read from the signed-in
 * person's own apps, so another account's is a page that does not exist.
 */

import { z } from "zod";
import { AppView } from "../app-view";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { workingApiUrl } from "@/lib/api-host-status";
import { appPageData } from "@/lib/polar/gateway/app-page";
import { polarKeyAccess } from "@/lib/polar/gateway/account-view";

export const dynamic = "force-dynamic";

export default async function AppPage({ params }: { params: Promise<{ appId: string }> }) {
    const { appId } = await params;
    const user = await requireUser();
    const id = z.string().uuid().safeParse(appId);
    const polar = id.success ? await polarKeyAccess(user.id) : null;
    const data = polar && id.success ? await appPageData(user.id, id.data) : null;
    if (!polar || !data) notFound();
    return (
        <AppView
            initial={data}
            models={polar.models}
            apiHost={await workingApiUrl()}
            readOnly={Boolean(user.viewingAs)}
        />
    );
}
