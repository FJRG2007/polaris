"use client";

/**
 * Which Polar pages wear the workbench's rail and sidebar. The workbench draws
 * its own, the settings have their own sidebar, and a shared transcript is read
 * by somebody else.
 */

import type { ReactNode } from "react";
import { PAGE_BLEED, cn } from "@polaris/ui";
import { usePathname } from "next/navigation";
import { framedPage } from "@/lib/polar/framed-pages";
import type { StoredLayout } from "@/lib/polar/workbench/layout-keeper";
import { PolarSideFrame } from "@/components/polar/polar-side-frame";

export function PolarSections({
    first,
    saves,
    userId,
    children
}: {
    first: StoredLayout;
    saves: boolean;
    userId: string;
    children: ReactNode;
}) {
    const here = framedPage(usePathname());
    if (!here) return children;
    return (
        <div className={cn(PAGE_BLEED, "flex bg-card")}>
            <PolarSideFrame first={first} saves={saves} userId={userId} here={here}>
                {children}
            </PolarSideFrame>
        </div>
    );
}
