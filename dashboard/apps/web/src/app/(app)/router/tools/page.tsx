/**
 * Router > Tools (/router/tools): ping, traceroute, interface traffic, torch and
 * Wake on LAN, run from a MikroTik router. An administrator's alone.
 */

import { requireAdmin } from "@/lib/session";
import { ToolsSection } from "./tools-view";

export const dynamic = "force-dynamic";

export default async function ToolsPage() {
    await requireAdmin();
    return <ToolsSection />;
}
