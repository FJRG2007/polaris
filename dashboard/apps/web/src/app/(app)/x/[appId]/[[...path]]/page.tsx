// The screens of an app published after this image was built, or of one the
// image carries that lives here: one route serves every such app, so a new app
// needs no new route (see lib/apps/runtime-catalog).
import "@/lib/app-host/server";
import { notFound } from "next/navigation";
import { findApp } from "@/lib/apps/catalog";
import { RUNTIME_APP_BASE } from "@/lib/apps/runtime-catalog-schema";
import { renderAppPage } from "@/lib/app-bundles/serve-page";

export const dynamic = "force-dynamic";

interface Props {
    readonly params: Promise<{ appId: string; path?: string[] }>;
    readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function Page({ params, searchParams }: Props) {
    const { appId, path } = await params;
    // An app the published catalog registered, or one the image carries whose
    // home is here too; an image app with an address of its own keeps that one.
    const app = findApp(appId);
    if (!app || (!app.runtime && app.opensAt !== `${RUNTIME_APP_BASE}/${appId}`)) notFound();
    return renderAppPage(`${RUNTIME_APP_BASE}/${appId}`, appId, {
        params: Promise.resolve(path ? { path } : {}),
        searchParams
    });
}
