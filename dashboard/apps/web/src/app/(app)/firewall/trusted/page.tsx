import { clientIp } from "@/lib/request-context";
import { requirePermission } from "@/lib/session";
import { FirewallInstancePanels } from "../instance-panels";

export const dynamic = "force-dynamic";

/** Instance-wide, so it is for whoever runs the instance and not a project's members. */
export default async function FirewallSectionPage() {
    await requirePermission("system.manage");
    return <FirewallInstancePanels section="trusted" callerIp={(await clientIp()) ?? null} />;
}
