// The services the Network filter can block, asked when a picker of them opens. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { dnsServiceCatalogAction } from "@/app/(app)/router/filter/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.object({}), () => dnsServiceCatalogAction());
