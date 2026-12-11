/**
 * A new Polar thread is named by the model it talks to, once, after its first
 * answer - the way LibreChat's `titleConvo` runs behind the reply and the client
 * asks `/gen_title/:id` for the result. Until then the thread carries its first
 * message, cut short, so the list shows something at once.
 *
 * The title costs one small call per thread, asked with the least reasoning the
 * model takes, never replaces a title somebody chose, and a failure keeps the
 * placeholder without a word on screen - the next turn asks again: a missing
 * title is not worth an error.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { answerText } from "@/lib/polar/control-tags";
import { POLAR_TITLE_MAX } from "@/lib/polar/shared";
import { classifyProviderFailure, failureLogLine } from "@/lib/polar/provider-failure";
import { generateText, type LanguageModel, type LanguageModelUsage, type UIMessage } from "ai";

/** Where a thread's title came from (`PolarThread.titleSource`). */
export type TitleSource = "placeholder" | "generating" | "model" | "user";

type TitleReasoning = Parameters<typeof generateText>[0]["reasoning"];

/** Told what the call spent, for the usage record. */
type TitleSpent = (usage: LanguageModelUsage) => Promise<void> | void;

/** How much of the conversation the model reads to name it. */
const EXCERPT_MAX = 2000;
/** The answer is a few words; reasoning models get room for a short thought. */
const OUTPUT_MAX = 256;
/** More words than a title has: a sentence, most often a refusal. */
const WORDS_MAX = 10;
/** A title nobody waits for still has to give up eventually. */
const TIMEOUT_MS = 20_000;

const SYSTEM = [
    "You name conversations for a sidebar.",
    "Reply with only a title of 3 to 6 words that says what the conversation is about.",
    "Write it in the language the user wrote in.",
    "No quotes, no emoji, no markdown, no punctuation at the end."
].join(" ");

/** Pictographs, their joiners and variation selectors, and flag letters. */
const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}‍︎️]/gu;
const QUOTES = /^["'`‘’“”«»「」*_#\s]+|["'`‘’“”«»「」*_\s]+$/g;

const titleSchema = z.string().min(1).max(POLAR_TITLE_MAX);

/**
 * The model's answer as a title, or null when nothing usable is left: the
 * first line only, a "Title:" label, quotes, emoji and closing punctuation
 * dropped, whitespace collapsed, and no longer than a rename may be.
 */
export function sanitizeTitle(raw: string): string | null {
    const line =
        answerText(raw)
            .split(/\r?\n/)
            .map((entry) => entry.trim())
            .find(Boolean) ?? "";
    let title = line
        .replace(/^title\s*:\s*/i, "")
        .replace(EMOJI, "")
        .replace(/\s+/g, " ")
        .replace(QUOTES, "")
        .replace(/[.!?,;:。！？…]+$/u, "")
        .replace(QUOTES, "")
        .trim();
    if (title.split(" ").length > WORDS_MAX) return null;
    if (title.length > POLAR_TITLE_MAX) title = title.slice(0, POLAR_TITLE_MAX).trimEnd();
    const parsed = titleSchema.safeParse(title);
    return parsed.success ? parsed.data : null;
}

/** The text of a message, for the model to read. */
function textOf(message: UIMessage | undefined): string {
    return (message?.parts ?? [])
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n")
        .trim()
        .slice(0, EXCERPT_MAX);
}

/** Which provider a model belongs to, for a log line. */
function providerOf(model: LanguageModel): string {
    return typeof model === "string" ? model : model.provider;
}

/**
 * One title from what was asked and what was answered: the sanitized title
 * (null when the answer was not one) and what the call spent. Throws as the
 * model call does. Code sessions are named with it too (`agents/session-title`).
 */
export async function askTitle(
    model: LanguageModel,
    asked: string,
    answered: string,
    reasoning?: TitleReasoning
): Promise<{ title: string | null; usage: LanguageModelUsage }> {
    const said = asked.slice(0, EXCERPT_MAX);
    const reply = answered.slice(0, EXCERPT_MAX);
    const { text, totalUsage } = await generateText({
        // The router retries and walks keys and fallbacks itself
        // (`router/chain.ts`); the SDK's own retries would walk it all again.
        maxRetries: 0,
        model,
        system: SYSTEM,
        prompt: `User:\n${said}${reply ? `\n\nAssistant:\n${reply}` : ""}`,
        maxOutputTokens: OUTPUT_MAX,
        reasoning,
        abortSignal: AbortSignal.timeout(TIMEOUT_MS)
    });
    return { title: sanitizeTitle(text), usage: totalUsage };
}

/** Title generations still running in this process, so the browser can wait for one. */
const running = new Map<string, Promise<void>>();

/**
 * Names the thread from its first exchange, if it still carries its
 * placeholder. The claim and the write are each conditional on the source, so
 * a second turn never asks again once it is named, a rename in between always
 * wins, and a turn with nothing to name it from claims nothing.
 */
export async function titlePolarThread(
    userId: string,
    threadId: string,
    model: LanguageModel,
    messages: readonly UIMessage[],
    reasoning?: TitleReasoning,
    spent?: TitleSpent
): Promise<void> {
    const asked = textOf(messages.find((message) => message.role === "user"));
    if (!asked) return;
    const { count } = await prisma.polarThread.updateMany({
        where: { id: threadId, userId, titleSource: "placeholder" },
        data: { titleSource: "generating" }
    });
    if (!count) return;
    const answered = textOf(messages.find((message) => message.role === "assistant"));
    let title: string | null = null;
    try {
        const named = await askTitle(model, asked, answered, reasoning);
        await spent?.(named.usage);
        title = named.title;
        if (!title) console.warn("polar: the model gave no usable title", { threadId });
    } catch (error) {
        // One line, not a stack: a key that is out of credit fails every turn,
        // and the reply already told the person why.
        console.warn(
            failureLogLine("naming a thread", providerOf(model), classifyProviderFailure(error), error)
        );
    }
    await prisma.polarThread.updateMany({
        where: { id: threadId, userId, titleSource: "generating" },
        data: title ? { title, titleSource: "model" } : { titleSource: "placeholder" }
    });
}

/** The model a title is asked of, with how hard it thinks and where it spends. */
export interface TitleModel {
    model: LanguageModel;
    reasoning?: TitleReasoning;
    spent?: TitleSpent;
}

/**
 * Starts naming the thread without holding anything up. The model may still
 * be being decided (the helper model, `helper-model.ts`): the job is counted
 * as running from this moment, so the screen's request waits for it either
 * way.
 */
export function startPolarTitle(
    userId: string,
    threadId: string,
    model: LanguageModel | Promise<TitleModel>,
    messages: readonly UIMessage[],
    reasoning?: TitleReasoning,
    spent?: TitleSpent
): void {
    if (running.has(threadId)) return;
    const chosen: Promise<TitleModel> =
        model instanceof Promise ? model : Promise.resolve({ model, reasoning, spent });
    const job = chosen
        .then((entry) =>
            titlePolarThread(userId, threadId, entry.model, messages, entry.reasoning, entry.spent)
        )
        .catch((error) =>
            console.warn(
                `polar: could not name the thread: ${error instanceof Error ? error.message : String(error)}`
            )
        )
        .finally(() => running.delete(threadId));
    running.set(threadId, job);
}

/** The thread's title once any naming in flight has finished (or given up). */
export async function settledPolarTitle(userId: string, threadId: string): Promise<string | null> {
    const job = running.get(threadId);
    if (job) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
            job,
            new Promise((resolve) => (timer = setTimeout(resolve, TIMEOUT_MS + 1000)))
        ]);
        clearTimeout(timer);
    }
    const thread = await prisma.polarThread.findFirst({
        where: { id: threadId, userId },
        select: { title: true }
    });
    return thread?.title ?? null;
}
