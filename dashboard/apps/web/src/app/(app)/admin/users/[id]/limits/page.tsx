/**
 * How far this person reaches inside each app: which of its things, and how many
 * of them they may hold.
 */

import { requireAdmin } from "@/lib/session";
import { Card, CardBody } from "@polaris/ui";
import { AccessLimits } from "@/components/access-limits";

export const dynamic = "force-dynamic";

export default async function UserAppLimitsPage({ params }: { params: Promise<{ id: string }> }) {
    await requireAdmin();
    const { id } = await params;
    return (
        <Card>
            <CardBody>
                <AccessLimits type="user" id={id} />
            </CardBody>
        </Card>
    );
}
