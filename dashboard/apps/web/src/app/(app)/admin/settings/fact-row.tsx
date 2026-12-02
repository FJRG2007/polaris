import type { ReactNode } from "react";
import { Skeleton } from "@polaris/ui";

/** One fact. A null value is one that has not arrived yet - the label is already
 *  right, so it stays and only the answer is a placeholder. A value that is not
 *  plain text (a relative date) carries its own hover text. */
export function FactRow({
    label,
    value,
    href
}: {
    label: string;
    value: ReactNode | null;
    href?: string;
}) {
    return (
        <>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="truncate font-medium" title={typeof value === "string" ? value : undefined}>
                {value === null ? (
                    <Skeleton className="h-4 w-24" />
                ) : href ? (
                    <a
                        className="text-primary hover:underline"
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                    >
                        {value}
                    </a>
                ) : (
                    value
                )}
            </dd>
        </>
    );
}
