import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { polarAccessFor } from "@/lib/polar/access";
import { getTranslations } from "@/lib/i18n/request";
import { homePathForUser, requireUser } from "@/lib/session";
import { SitesScreen } from "@/components/polar/sites/sites-screen";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("sites.title") };
}

export default async function PolarSitesPage() {
    const user = await requireUser();
    if (!(await polarAccessFor(user.id)).use) redirect(await homePathForUser(user));
    return <SitesScreen />;
}
