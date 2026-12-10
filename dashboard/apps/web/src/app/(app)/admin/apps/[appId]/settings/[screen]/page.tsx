/**
 * A further screen of a built-in app's administrator settings - Chat's files
 * from Drive, organizations, link safety and calls, Polar's AI providers and its model marketplace.
 * The first screen is the settings page itself; an app or a screen that has
 * none here is a 404.
 */

import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/session";
import { ChatSettingsPage } from "../_chat/chat-screen";
import { isChatAdminScreen } from "../_chat/chat-settings";
import { PolarProvidersScreen } from "../_polar/providers/providers-screen";
import { PolarMarketplaceScreen } from "../_polar/marketplace/marketplace-screen";

export const dynamic = "force-dynamic";

export default async function AppSettingsScreenPage({
    params
}: {
    params: Promise<{ appId: string; screen: string }>;
}) {
    await requireAdmin();
    const { appId, screen } = await params;
    if (appId === "polar" && screen === "providers") return <PolarProvidersScreen />;
    if (appId === "polar" && screen === "marketplace") return <PolarMarketplaceScreen />;
    if (appId !== "chat" || screen === "" || !isChatAdminScreen(screen)) notFound();
    return <ChatSettingsPage screen={screen} />;
}
