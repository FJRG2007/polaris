import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ToastProvider } from "@polaris/ui";
import { requireUser } from "@/lib/session";
import { PolarBarChat } from "./polar-bar-chat";
import { polarAccessFor } from "@/lib/polar/access";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";
import { PolarProvider } from "@/components/polar/polar-state";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("page.title") };
}

/** The floating Polar the desktop app keeps over every window: the same chat,
 *  with none of the app's frame around it. */
export default async function PolarBarPage() {
    const user = await requireUser();
    const access = await polarAccessFor(user.id);
    if (!access.use) redirect("/polar");
    return (
        <Messages namespaces={["chat", "shortcuts", "polar"]}>
            <ToastProvider>
                <PolarProvider allowed>
                    <PolarBarChat />
                </PolarProvider>
            </ToastProvider>
        </Messages>
    );
}
