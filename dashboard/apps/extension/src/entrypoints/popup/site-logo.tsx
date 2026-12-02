/**
 * The square beside a login in the popup: the site's logo, or its letters.
 *
 * The logo comes from the Polaris the extension is on, through the worker (see
 * `src/lib/site-logo.ts`), the same service the dashboard's Vault and Mail draw
 * from. Every row gets the same square whether a logo arrived or not, so the
 * names beside them start on one edge.
 */

import { useEffect, useState } from "react";
import { askBackground } from "@/lib/messages";

/** One question per site for the popup's life, however many rows show it. */
const asked = new Map<string, Promise<string | null>>();

function logoFor(host: string): Promise<string | null> {
    let answer = asked.get(host);
    if (!answer) {
        answer = askBackground({ kind: "siteLogo", host }).then((reply) =>
            reply.ok && "logo" in reply ? reply.logo : null
        );
        asked.set(host, answer);
    }
    return answer;
}

/** Up to two letters for a row with no logo: the first of the first two words. */
export function initials(name: string): string {
    const words = name
        .trim()
        .split(/[\s._-]+/)
        .filter(Boolean);
    const letters = words.slice(0, 2).map((word) => Array.from(word)[0] ?? "");
    return letters.join("").toUpperCase() || "?";
}

export function SiteLogo({ name, host }: { name: string; host: string | null }): React.JSX.Element {
    const [logo, setLogo] = useState<string | null>(null);

    useEffect(() => {
        if (!host) return;
        let live = true;
        void logoFor(host).then((found) => {
            if (live) setLogo(found);
        });
        return () => {
            live = false;
        };
    }, [host]);

    return (
        <span className="site-logo" aria-hidden="true" data-site-logo="">
            {logo ? (
                <img src={logo} alt="" draggable={false} onError={() => setLogo(null)} />
            ) : (
                initials(name)
            )}
        </span>
    );
}
