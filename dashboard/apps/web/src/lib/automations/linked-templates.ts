/**
 * Templates an installed app builds in its own screens, offered in the central
 * gallery beside the built-in ones: picking one opens the app's builder with
 * the template chosen instead of creating a graph here. Places' four start from
 * a device, which only Places can pick, so they open Places' new-automation
 * screen. The keys follow Places' own `TEMPLATES`; a test holds them together.
 */

import { sessionCan, type SessionUser } from "@/lib/session";
import { isAppInstalled } from "@/lib/apps/install-presence";

export const LINKED_TEMPLATES = [
    { key: "autoOff", app: "home", href: "/places/devices/automations/new?template=autoOff" },
    { key: "schedule", app: "home", href: "/places/devices/automations/new?template=schedule" },
    { key: "follow", app: "home", href: "/places/devices/automations/new?template=follow" },
    { key: "mirror", app: "home", href: "/places/devices/automations/new?template=mirror" }
] as const;
export type LinkedTemplateKey = (typeof LINKED_TEMPLATES)[number]["key"];

/** What the gallery needs of one: where it opens, and the app whose icon it wears. */
export interface LinkedTemplateCard {
    readonly key: string;
    readonly app: string;
    readonly name: string;
    readonly description: string;
    readonly href: string;
}

/** The linked templates this account may use: the app installed and readable by them. */
export async function availableLinkedTemplates(
    user: SessionUser
): Promise<(typeof LINKED_TEMPLATES)[number][]> {
    const [installed, allowed] = await Promise.all([
        isAppInstalled("home").catch(() => false),
        sessionCan(user, "home.read").catch(() => false)
    ]);
    return installed && allowed ? [...LINKED_TEMPLATES] : [];
}
