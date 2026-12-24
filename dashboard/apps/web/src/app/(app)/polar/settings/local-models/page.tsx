import { redirect } from "next/navigation";
import { oldSearchTarget } from "@/lib/marketplace/address";
import { SettingsSectionPage, sectionMetadata } from "../section-page";

export const generateMetadata = () => sectionMetadata("local-models");

export default async function Page({
    searchParams
}: {
    searchParams: Promise<{ q?: string | string[]; tab?: string | string[] }>;
}) {
    const moved = oldSearchTarget(await searchParams);
    if (moved) redirect(moved);
    return <SettingsSectionPage id="local-models" />;
}
