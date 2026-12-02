/** One Gemini model, or `{model}:generateContent`, `:streamGenerateContent` and `:countTokens` (`lib/polar/compat/gemini.ts`). */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { geminiAction, getGeminiModel } from "@/lib/polar/compat/gemini";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ model: string }> };

export const GET = withKeyUsage(async (request: Request, context: Context) =>
    getGeminiModel(request, (await context.params).model)
);

export const POST = withKeyUsage(async (request: Request, context: Context) =>
    geminiAction(request, (await context.params).model)
);
