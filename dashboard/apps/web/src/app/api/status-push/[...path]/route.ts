// Status pages' heartbeat address. It is the app's own (see lib/app-bundles/serve-route).
import "@/lib/app-host/server";
import { appRouteHandler } from "@/lib/app-bundles/serve-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = appRouteHandler("GET");
export const HEAD = appRouteHandler("HEAD");
export const POST = appRouteHandler("POST");
export const OPTIONS = appRouteHandler("OPTIONS");
