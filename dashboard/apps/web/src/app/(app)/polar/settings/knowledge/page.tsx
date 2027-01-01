import type { Metadata } from "next";
import { getTranslations } from "@/lib/i18n/request";
import { KnowledgeList } from "@/components/polar/knowledge/knowledge-list";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: `${t("knowledge.title")} - ${t("settings.title")}` };
}

export default function Page() {
    return <KnowledgeList />;
}
