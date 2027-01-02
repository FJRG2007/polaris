import { z } from "zod";
import { notFound } from "next/navigation";
import { KnowledgePage } from "@/components/polar/knowledge/knowledge-page";

const uuid = z.string().uuid();

export default async function Page({
    params,
    searchParams
}: {
    params: Promise<{ id: string }>;
    searchParams: Promise<{ passage?: string }>;
}) {
    const id = uuid.safeParse((await params).id);
    if (!id.success) notFound();
    const passage = uuid.safeParse((await searchParams).passage);
    return <KnowledgePage key={id.data} id={id.data} passage={passage.success ? passage.data : null} />;
}
