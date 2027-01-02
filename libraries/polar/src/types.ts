import type { Infer, JsonSchema, Schema } from "./schema.js";

export type ContentPart =
    | { type: "text"; text: string; }
    | { type: "image_url"; image_url: { url: string; detail?: "auto" | "low" | "high"; }; }
    /** `file_data` is a `data:` URL. */
    | { type: "file"; file: { file_data: string; filename?: string; }; };

export interface ToolCallMessage {
    id: string;
    type: "function";
    function: { name: string; arguments: string; };
}

export type Message =
    | { role: "system" | "developer" | "user"; content: string | ContentPart[]; }
    | {
          role: "assistant";
          content: string | null;
          tool_calls?: ToolCallMessage[];
          reasoning_content?: string;
      }
    | { role: "tool"; content: string; tool_call_id: string; };

export interface Tool {
    name: string;
    description?: string;
    /** The arguments, as a JSON Schema or a Standard Schema. */
    parameters?: Schema;
    /** Runs the call. Without it the call is returned to you instead. */
    run?: (args: any, context: { signal: AbortSignal | undefined; }) => unknown;
}

export interface ToolCall {
    id: string;
    name: string;
    /** The arguments as the model wrote them. */
    arguments: string;
    /** The same, parsed; undefined when they are not JSON. */
    args: unknown;
}

export interface Usage {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
}

/** Who answered, as far as the server says. */
export interface Route {
    model: string | undefined;
    provider: string | undefined;
    /** Steps refused before the one that answered. */
    fallbacks: number | undefined;
}

export interface Answer<T = unknown> extends Route {
    text: string;
    reasoning: string;
    finishReason: string;
    /** Calls the model made that were not run here. */
    toolCalls: ToolCall[];
    usage: Usage | undefined;
    /** The conversation including what was just answered, ready to continue. */
    messages: Message[];
    /** The validated value, when a `schema` was given. */
    object: T;
}

export interface CallOptions {
    /** Labels for your own usage reports. */
    tags?: Record<string, string>;
    signal?: AbortSignal;
    timeoutMs?: number;
}

export interface ChatParams<S extends Schema | undefined = Schema | undefined> extends CallOptions {
    /** A model id, a name your app defined, several to try in order, or absent for "auto". */
    model?: string | string[];
    messages?: Message[];
    /** Short for one user message. */
    prompt?: string;
    system?: string;
    tools?: Tool[];
    toolChoice?: "auto" | "none" | "required" | { name: string; };
    /** Most rounds of tool calls. Default 8. */
    maxSteps?: number;
    schema?: S;
    /** For a Standard Schema that cannot describe itself as JSON Schema. */
    jsonSchema?: JsonSchema;
    maxTokens?: number;
    temperature?: number;
    topP?: number;
    stop?: string | string[];
    reasoningEffort?: string;
}

export type ObjectParams<S extends Schema> = ChatParams<S> & { schema: S; };

export type Typed<S> = Answer<S extends Schema ? Infer<S> : undefined>;

export type StreamPart =
    | { type: "text"; text: string; }
    | { type: "reasoning"; text: string; }
    | { type: "tool-call"; call: ToolCall; }
    | { type: "tool-result"; call: ToolCall; result: string; }
    | { type: "finish"; answer: Answer; };
