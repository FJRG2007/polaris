/** Every page of one router (/router/equipment/<id>/...): the router's frame and its section nav. */

import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/session";
import { RouterShell } from "../router-shell";
import { firstEquipmentList } from "../../first-list";

export const dynamic = "force-dynamic";

const ID = /^[\w-]{1,64}$/;

export default async function RouterLayout({
    children,
    params
}: {
    children: ReactNode;
    params: Promise<{ id: string }>;
}) {
    await requireAdmin();
    const { id } = await params;
    if (!ID.test(id)) notFound();
    return (
        <RouterShell routerId={id} initial={await firstEquipmentList()}>
            {children}
        </RouterShell>
    );
}
