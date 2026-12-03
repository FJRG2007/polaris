/**
 * The document reader's last engine: Polar's own models, through the keys,
 * fallbacks and limits Polar already has. Nothing new is set up for it, so it
 * works on an existing install with no change to its environment: whatever
 * answers Polar for this person answers here.
 *
 * Two kinds of call:
 *   - a picture, to a model that reads pictures (the automatic pick for a turn
 *     carrying one file), for its lines or for its receipt fields;
 *   - a document's text, to the fastest plain model, for its receipt fields.
 *
 * Bytes are held in memory for the call only and never stored.
 *
 * Server-only.
 */

import { generateText } from "ai";
import { PLAIN_TURN } from "@/lib/polar/automatic";
import { automaticChoice } from "@/lib/polar/shared";
import * as reader from "@polaris/core/document-reader";
import { answeredBy, resolvePolarModel } from "@/lib/polar/models";
import { classifyProviderFailure, failureLogLine } from "@/lib/polar/provider-failure";
import { helperMaySpend, helperReasoning, type PolarHelper } from "@/lib/polar/helper-model";
import { answerUsage, recordPolarUsage, routeRecord, type PolarUsageSurface } from "@/lib/polar/usage";

/** A turn carrying one file: the automatic pick keeps a model that reads it. */
const IMAGE_TURN = { ...PLAIN_TURN, files: 1 };

/** Long enough for a supermarket ticket's lines, short enough to cut off a model that rambles. */
const RECEIPT_MAX_TOKENS = 2_000;
/** A page of lines with their boxes. */
const LINES_MAX_TOKENS = 8_000;

async function helper(userId: string, kind: "image" | "text"): Promise<PolarHelper | null> {
    const resolved = await resolvePolarModel(userId, automaticChoice("fast"), kind === "image" ? IMAGE_TURN : PLAIN_TURN);
    return typeof resolved === "string" ? null : { resolved, source: "automatic" };
}

/** Whether Polar has a model that reads pictures for this person. Sends nothing. */
export async function polarReadsImages(userId: string): Promise<boolean> {
    return helper(userId, "image").then(
        (found) => found !== null,
        () => false
    );
}

/** The refusal a provider's failure is reported as. The provider's own words stay in the log. */
function refusalFor(error: unknown, providerName: string): reader.ReadRefusal {
    const failure = classifyProviderFailure(error);
    console.warn(failureLogLine("reading a document", providerName, failure, error));
    switch (failure.kind) {
        case "rate":
        case "busy":
            return new reader.ReadRefusal("rate-limited");
        case "key":
            return new reader.ReadRefusal("provider-auth");
        case "credit":
        case "paid":
            return new reader.ReadRefusal("limit");
        default:
            return new reader.ReadRefusal("provider-error");
    }
}

type Content =
    | { kind: "image"; image: Uint8Array; mediaType: string; prompt: string; system?: string }
    | { kind: "text"; prompt: string; system: string };

interface Call {
    userId: string;
    surface: PolarUsageSurface;
    maxOutputTokens: number;
    content: Content;
}

/**
 * One call to Polar's model, its usage recorded like every other Polar call.
 * @throws ReadRefusal for every way it can fail.
 */
async function ask(call: Call): Promise<string> {
    const found = await helper(call.userId, call.content.kind);
    if (!found) throw new reader.ReadRefusal("not-configured");
    if (!(await helperMaySpend(call.userId, found))) throw new reader.ReadRefusal("limit");
    const { content } = call;
    try {
        const answer = await generateText({
            // The router retries and walks keys and fallbacks itself
            // (`router/chain.ts`); the SDK's own retries would walk it all again.
            maxRetries: 0,
            model: found.resolved.model,
            ...(content.system ? { system: content.system } : {}),
            messages: [
                content.kind === "image"
                    ? {
                          role: "user",
                          content: [
                              { type: "text", text: content.prompt },
                              { type: "image", image: content.image, mediaType: content.mediaType }
                          ]
                      }
                    : { role: "user", content: content.prompt }
            ],
            temperature: 0,
            maxOutputTokens: call.maxOutputTokens,
            reasoning: helperReasoning(found),
            abortSignal: AbortSignal.timeout(90_000)
        });
        const { option, credential } = answeredBy(found.resolved);
        await recordPolarUsage({
            userId: call.userId,
            threadId: null,
            messageId: null,
            provider: option.provider,
            model: option.model,
            payer: credential.source === "instance" ? "instance" : "own",
            usage: answerUsage(answer.totalUsage, option),
            surface: call.surface,
            ...routeRecord(found.resolved)
        }).catch((error: unknown) => console.error("documents: could not record usage", error));
        return answer.text;
    } catch (error) {
        throw refusalFor(error, found.resolved.option.providerName);
    }
}

/** The lines in a picture, read by Polar's vision model. */
export async function polarReadLines(
    userId: string,
    image: Uint8Array,
    mediaType: string,
    surface: PolarUsageSurface
): Promise<reader.DocumentRead> {
    const reply = await ask({
        userId,
        surface,
        maxOutputTokens: LINES_MAX_TOKENS,
        content: { kind: "image", image, mediaType, prompt: reader.READ_LINES_PROMPT }
    });
    const lines = reader.parseLinesReply(reply);
    if (!lines) throw new reader.ReadRefusal("provider-error");
    return reader.buildRead(lines, "polar");
}

/** A receipt's fields, read from a picture of it by Polar's vision model. */
export async function polarReceiptFromImage(
    userId: string,
    image: Uint8Array,
    mediaType: string,
    surface: PolarUsageSurface
): Promise<reader.ParsedReceipt> {
    const reply = await ask({
        userId,
        surface,
        maxOutputTokens: RECEIPT_MAX_TOKENS,
        content: {
            kind: "image",
            image,
            mediaType,
            system: reader.RECEIPT_VISION_SYSTEM_PROMPT,
            prompt: reader.RECEIPT_VISION_USER_PROMPT
        }
    });
    return reader.parseReceiptReply(reply);
}

/** A receipt's fields, read from its text by Polar's fastest plain model. */
export async function polarReceiptFromText(
    userId: string,
    text: string,
    surface: PolarUsageSurface
): Promise<reader.ParsedReceipt> {
    const reply = await ask({
        userId,
        surface,
        maxOutputTokens: RECEIPT_MAX_TOKENS,
        content: {
            kind: "text",
            system: reader.RECEIPT_TEXT_SYSTEM_PROMPT,
            prompt: reader.receiptTextPrompt(text.slice(0, reader.MAX_DOCUMENT_TEXT))
        }
    });
    return reader.parseReceiptReply(reply);
}
