/**
 * The page a confirm or unsubscribe link opens. The token is the credential,
 * and opening it changes nothing: a mail scanner that follows links must not
 * confirm or cancel anybody.
 */

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { tokenInput } from "../../../../../model/subscriptions";
import { Subscription } from "../../../../../screens/subscription";
import { subscriptionByToken } from "../../../../../lib/subscriptions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { robots: { index: false } };

export default async function SubscriptionPage({
    params
}: {
    params: Promise<Record<string, string | string[]>>;
}) {
    const { slug, token } = await params;
    const parsed = tokenInput.safeParse({ token });
    const view = parsed.success ? await subscriptionByToken(parsed.data.token) : null;
    if (!view || !parsed.success || typeof slug !== "string") notFound();
    return (
        <main className="min-h-dvh bg-background text-foreground">
            <Subscription
                token={parsed.data.token}
                view={view}
                back={`/status/${encodeURIComponent(slug)}`}
            />
        </main>
    );
}
