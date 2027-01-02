/**
 * POST /api/polar/connectors/:id/app - what a connector's page drawn in the
 * chat asks for: the page itself, a resource, or one of its own server's tools.
 *
 * The page names a tool and nothing else decides: the tool has to be on the
 * list its server offers pages, the answer the person set for it holds here as
 * it does for the model, and a tool that asks runs only with their "Run it".
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarLockdownOn } from "@polaris/auth";
import { polarCaller } from "@/lib/polar/access";
import * as rules from "@/lib/polar/connectors/policy";
import * as session from "@/lib/polar/connectors/session";
import { ownConnector } from "@/lib/polar/connectors/store";
import { appPageOf, appRequestSchema } from "@/lib/polar/connectors/app-shared";
import { connectorGate, readJsonBody, refuse } from "@/lib/polar/connectors/caller";

export const dynamic = "force-dynamic";

/** An answer handed to a page, serialized. */
const ANSWER_MAX = 2_000_000;

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const refused = await connectorGate(user, 120);
    if (refused) return refused;
    if (await polarLockdownOn(user.id)) return refuse("lockdown", 403);
    const id = z
        .string()
        .uuid()
        .safeParse((await params).id);
    if (!id.success) return refuse("not_found", 404);
    const body = appRequestSchema.safeParse(await readJsonBody(request, 2 * rules.INPUT_MAX));
    if (!body.success) return refuse("invalid", 400);
    const ask = body.data;
    const found = await ownConnector(user.id, id.data);
    if (!found || !found.row.enabled) return refuse("not_found", 404);

    try {
        if (ask.op === "open") {
            const page = appPageOf(
                await session.readConnectorResource(user.id, id.data, ask.uri),
                ask.uri
            );
            return page ? NextResponse.json({ page }) : refuse("no_page", 404);
        }
        if (ask.op === "read") {
            return answer(await session.readConnectorResource(user.id, id.data, ask.uri));
        }
        const tool = found.row.tools.find((one) => one.name === ask.tool);
        if (!tool?.app?.app) return refuse("not_allowed", 403);
        const policy = rules.effectiveToolPolicy(tool, found.row.policies);
        if (policy === "block") return refuse("not_allowed", 403);
        const input = rules.coerceInput(tool.inputSchema, ask.input);
        if (
            !rules.inputFits(tool.inputSchema, input) ||
            JSON.stringify(input).length > rules.INPUT_MAX
        ) {
            return refuse("invalid", 400);
        }
        if (policy === "ask" && !ask.approved) {
            // What the card asks with, and the name its "Always allow" is stored under.
            return NextResponse.json(
                {
                    error: "needs_approval",
                    name: rules.connectorToolName(found.row, tool.name),
                    title: `${found.row.name}: ${tool.title ?? tool.name}`.slice(0, 200),
                    destructive: tool.destructive
                },
                { status: 409 }
            );
        }
        return answer(
            await session.callConnectorTool(
                user.id,
                id.data,
                tool.name,
                input as Record<string, unknown>,
                request.signal
            )
        );
    } catch (error) {
        if (error instanceof session.ConnectorError) return refuse(error.code, 502);
        console.error("polar: a connector's page could not be served", error);
        return refuse("failed", 502);
    }
}

/** A server's own answer, as it is, unless it is too big to hand to a page. */
function answer(result: unknown): NextResponse {
    return JSON.stringify(result ?? null).length > ANSWER_MAX
        ? refuse("too_large", 502)
        : NextResponse.json({ result });
}
