/** The apps this account is suspended from, while the rest of it keeps working. */

import { requireAdmin } from "@/lib/session";
import { SuspensionsCard } from "../suspensions-card";

export const dynamic = "force-dynamic";

export default async function UserSuspensionsPage({ params }: { params: Promise<{ id: string }> }) {
    await requireAdmin();
    const { id } = await params;
    return <SuspensionsCard userId={id} />;
}
