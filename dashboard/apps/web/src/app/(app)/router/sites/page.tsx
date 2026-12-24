/**
 * Router > Sites (/router/sites): every place with routers, and how each of
 * them stands. An administrator's, like the rest of the Router app.
 */

import { requireAdmin } from "@/lib/session";
import { SitesSection } from "./sites-view";

export const dynamic = "force-dynamic";

export default async function SitesPage() {
    await requireAdmin();
    return <SitesSection />;
}
