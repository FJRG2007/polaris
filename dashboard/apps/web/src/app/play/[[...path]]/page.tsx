// Joining a party game by its code, with or without an account. The page is the
// Games app's own (see lib/app-bundles/serve-page).
import "@/lib/app-host/server";
import type { Metadata } from "next";
import { renderAppPage, type AppPageProps } from "@/lib/app-bundles/serve-page";

export const dynamic = "force-dynamic";

/** A code is a way into a game: never indexed. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function Page(props: AppPageProps) {
    return renderAppPage("/play", "arcade", props, { public: true });
}
