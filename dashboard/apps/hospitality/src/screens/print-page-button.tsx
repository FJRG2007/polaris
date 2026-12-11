"use client";

/** Prints the page it is on (the receipt), and is left off the paper itself. */

import { Button } from "@polaris/ui";
import { Printer } from "lucide-react";

export function PrintPageButton({ label }: { label: string }) {
    return (
        <Button variant="outline" className="print:hidden" onClick={() => window.print()}>
            <Printer aria-hidden /> {label}
        </Button>
    );
}
