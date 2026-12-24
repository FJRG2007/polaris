/**
 * Chat services, each through its own bot API:
 * - Slack Web API (https://api.slack.com/methods), a bot token (`xoxb-`).
 * - Discord HTTP API v10 (https://discord.com/developers/docs/resources/message), a bot token.
 * - Telegram Bot API (https://core.telegram.org/bots/api), the token BotFather gives.
 *
 * Slack and Telegram answer 200 with `ok: false` when they refuse, so their
 * actions read that as a failure and show the service's own reason.
 */

import type { PackageManifestInput } from "../registry";

const SLACK = "https://slack.com/api";
const SLACK_ERROR = { path: "ok", equals: false, messagePath: "error" } as const;
const channel = { key: "channel", kind: "string", label: "Channel", hint: "The channel's id, such as C0123456789.", required: true, max: 100 } as const;
const slackTs = { key: "ts", kind: "string", label: "Message timestamp", hint: "The ts of the message, from an earlier step.", required: true, max: 40 } as const;

export const SLACK_PACKAGE: PackageManifestInput = {
    id: "slack",
    version: "1.0.0",
    name: "Slack",
    description: "Post, edit and react to messages, and list channels, as a Slack app.",
    icon: "slack",
    category: "messaging",
    hosts: ["slack.com"],
    auth: { kind: "token", in: "header", name: "authorization", prefix: "Bearer " },
    rateLimit: { requests: 50, perSeconds: 60 },
    credentialHelp: "https://api.slack.com/apps",
    actions: [
        {
            id: "postMessage",
            version: 1,
            label: "Send a message",
            fields: [channel, { key: "text", kind: "text", label: "Message", required: true, max: 20000 }, { key: "threadTs", kind: "string", label: "Reply in thread", hint: "The ts of the message to answer.", max: 40 }],
            output: ["channel", "ts"],
            run: {
                kind: "request",
                request: { method: "POST", url: `${SLACK}/chat.postMessage`, body: { channel: "{{input.channel}}", text: "{{input.text}}", thread_ts: "{{input.threadTs}}" } },
                response: { errorWhen: SLACK_ERROR }
            }
        },
        {
            id: "updateMessage",
            version: 1,
            label: "Edit a message",
            fields: [channel, slackTs, { key: "text", kind: "text", label: "New text", required: true, max: 20000 }],
            output: ["channel", "ts"],
            run: {
                kind: "request",
                request: { method: "POST", url: `${SLACK}/chat.update`, body: { channel: "{{input.channel}}", ts: "{{input.ts}}", text: "{{input.text}}" } },
                response: { errorWhen: SLACK_ERROR }
            }
        },
        {
            id: "deleteMessage",
            version: 1,
            label: "Delete a message",
            fields: [channel, slackTs],
            run: {
                kind: "request",
                request: { method: "POST", url: `${SLACK}/chat.delete`, body: { channel: "{{input.channel}}", ts: "{{input.ts}}" } },
                response: { errorWhen: SLACK_ERROR }
            }
        },
        {
            id: "addReaction",
            version: 1,
            label: "React to a message",
            fields: [channel, slackTs, { key: "name", kind: "string", label: "Emoji name", hint: "Without colons, such as thumbsup.", required: true, max: 100 }],
            run: {
                kind: "request",
                request: { method: "POST", url: `${SLACK}/reactions.add`, body: { channel: "{{input.channel}}", timestamp: "{{input.ts}}", name: "{{input.name}}" } },
                response: { errorWhen: SLACK_ERROR }
            }
        },
        {
            id: "listChannels",
            version: 1,
            label: "List channels",
            fields: [{ key: "types", kind: "choice", label: "Kind", options: [{ value: "public_channel", label: "Public" }, { value: "private_channel", label: "Private" }, { value: "public_channel,private_channel", label: "Both" }] }],
            idempotent: true,
            run: {
                kind: "request",
                request: { method: "GET", url: `${SLACK}/conversations.list`, query: { types: "{{input.types}}", exclude_archived: "true", limit: "200" } },
                response: { pick: "channels", errorWhen: SLACK_ERROR },
                pagination: { kind: "cursor", cursorPath: "response_metadata.next_cursor", param: "cursor", maxPages: 5 }
            }
        },
        {
            id: "findUserByEmail",
            version: 1,
            label: "Find a person by email",
            fields: [{ key: "email", kind: "string", label: "Email", required: true, max: 320 }],
            output: ["id", "name", "real_name"],
            idempotent: true,
            run: {
                kind: "request",
                request: { method: "GET", url: `${SLACK}/users.lookupByEmail`, query: { email: "{{input.email}}" } },
                response: { pick: "user", errorWhen: SLACK_ERROR }
            }
        }
    ]
};

const DISCORD = "https://discord.com/api/v10";
const discordChannel = { key: "channelId", kind: "string", label: "Channel id", hint: "Turn on Developer Mode in Discord, then Copy Channel ID.", required: true, max: 30 } as const;
const discordMessage = { key: "messageId", kind: "string", label: "Message id", required: true, max: 30 } as const;

export const DISCORD_PACKAGE: PackageManifestInput = {
    id: "discord",
    version: "1.0.0",
    name: "Discord",
    description: "Send, edit, delete and react to messages as a Discord bot.",
    icon: "discord",
    category: "messaging",
    hosts: ["discord.com"],
    auth: { kind: "token", in: "header", name: "authorization", prefix: "Bot " },
    rateLimit: { requests: 5, perSeconds: 5 },
    credentialHelp: "https://discord.com/developers/applications",
    actions: [
        {
            id: "sendMessage",
            version: 1,
            label: "Send a message",
            fields: [discordChannel, { key: "content", kind: "text", label: "Message", required: true, max: 2000 }, { key: "replyTo", kind: "string", label: "Reply to message id", max: 30 }],
            output: ["id", "channel_id"],
            run: {
                kind: "request",
                request: {
                    method: "POST",
                    url: `${DISCORD}/channels/{{input.channelId}}/messages`,
                    body: { content: "{{input.content}}", message_reference: { message_id: "{{input.replyTo}}" } }
                }
            }
        },
        {
            id: "editMessage",
            version: 1,
            label: "Edit a message",
            fields: [discordChannel, discordMessage, { key: "content", kind: "text", label: "New text", required: true, max: 2000 }],
            output: ["id"],
            run: { kind: "request", request: { method: "PATCH", url: `${DISCORD}/channels/{{input.channelId}}/messages/{{input.messageId}}`, body: { content: "{{input.content}}" } } }
        },
        {
            id: "deleteMessage",
            version: 1,
            label: "Delete a message",
            fields: [discordChannel, discordMessage],
            run: { kind: "request", request: { method: "DELETE", url: `${DISCORD}/channels/{{input.channelId}}/messages/{{input.messageId}}` } }
        },
        {
            id: "addReaction",
            version: 1,
            label: "React to a message",
            fields: [discordChannel, discordMessage, { key: "emoji", kind: "string", label: "Emoji", hint: "A Unicode emoji, or name:id for a custom one.", required: true, max: 100 }],
            run: { kind: "request", request: { method: "PUT", url: `${DISCORD}/channels/{{input.channelId}}/messages/{{input.messageId}}/reactions/{{input.emoji}}/@me` } }
        },
        {
            id: "listMessages",
            version: 1,
            label: "Read recent messages",
            fields: [discordChannel, { key: "limit", kind: "number", label: "How many", min: 1, max: 100 }],
            idempotent: true,
            run: { kind: "request", request: { method: "GET", url: `${DISCORD}/channels/{{input.channelId}}/messages`, query: { limit: "{{input.limit}}" } } }
        }
    ]
};

const TELEGRAM = "https://api.telegram.org/bot{{credential}}";
const TELEGRAM_RESPONSE = { pick: "result", errorWhen: { path: "ok", equals: false, messagePath: "description" } } as const;
const chatId = { key: "chatId", kind: "string", label: "Chat id", hint: "A chat's number, or @channelusername.", required: true, max: 100 } as const;
const parseMode = {
    key: "parseMode",
    kind: "choice" as const,
    label: "Formatting",
    options: [{ value: "HTML", label: "HTML" }, { value: "MarkdownV2", label: "MarkdownV2" }]
};

export const TELEGRAM_PACKAGE: PackageManifestInput = {
    id: "telegram",
    version: "1.0.0",
    name: "Telegram",
    description: "Send and edit messages, photos and files as a Telegram bot.",
    icon: "telegram",
    category: "messaging",
    hosts: ["api.telegram.org"],
    auth: { kind: "token", in: "path" },
    rateLimit: { requests: 30, perSeconds: 1 },
    credentialHelp: "https://core.telegram.org/bots/features#botfather",
    actions: [
        {
            id: "sendMessage",
            version: 1,
            label: "Send a message",
            fields: [chatId, { key: "text", kind: "text", label: "Message", required: true, max: 4096 }, parseMode, { key: "silent", kind: "boolean", label: "Send silently" }],
            output: ["message_id", "chat", "date"],
            run: {
                kind: "request",
                request: { method: "POST", url: `${TELEGRAM}/sendMessage`, body: { chat_id: "{{input.chatId}}", text: "{{input.text}}", parse_mode: "{{input.parseMode}}", disable_notification: "{{input.silent}}" } },
                response: TELEGRAM_RESPONSE
            }
        },
        {
            id: "sendPhoto",
            version: 1,
            label: "Send a photo",
            fields: [chatId, { key: "photo", kind: "string", label: "Photo address", hint: "A public https link to the image.", required: true, max: 2000 }, { key: "caption", kind: "text", label: "Caption", max: 1024 }, parseMode],
            output: ["message_id"],
            run: {
                kind: "request",
                request: { method: "POST", url: `${TELEGRAM}/sendPhoto`, body: { chat_id: "{{input.chatId}}", photo: "{{input.photo}}", caption: "{{input.caption}}", parse_mode: "{{input.parseMode}}" } },
                response: TELEGRAM_RESPONSE
            }
        },
        {
            id: "sendDocument",
            version: 1,
            label: "Send a file",
            fields: [chatId, { key: "document", kind: "string", label: "File address", hint: "A public https link to the file.", required: true, max: 2000 }, { key: "caption", kind: "text", label: "Caption", max: 1024 }],
            output: ["message_id"],
            run: {
                kind: "request",
                request: { method: "POST", url: `${TELEGRAM}/sendDocument`, body: { chat_id: "{{input.chatId}}", document: "{{input.document}}", caption: "{{input.caption}}" } },
                response: TELEGRAM_RESPONSE
            }
        },
        {
            id: "editMessageText",
            version: 1,
            label: "Edit a message",
            fields: [chatId, { key: "messageId", kind: "string", label: "Message id", required: true, max: 20 }, { key: "text", kind: "text", label: "New text", required: true, max: 4096 }, parseMode],
            run: {
                kind: "request",
                request: { method: "POST", url: `${TELEGRAM}/editMessageText`, body: { chat_id: "{{input.chatId}}", message_id: "{{input.messageId}}", text: "{{input.text}}", parse_mode: "{{input.parseMode}}" } },
                response: TELEGRAM_RESPONSE
            }
        },
        {
            id: "deleteMessage",
            version: 1,
            label: "Delete a message",
            fields: [chatId, { key: "messageId", kind: "string", label: "Message id", required: true, max: 20 }],
            run: {
                kind: "request",
                request: { method: "POST", url: `${TELEGRAM}/deleteMessage`, body: { chat_id: "{{input.chatId}}", message_id: "{{input.messageId}}" } },
                response: TELEGRAM_RESPONSE
            }
        },
        {
            id: "getMe",
            version: 1,
            label: "Check the bot",
            description: "The bot's own name and id: a quick test of the connection.",
            fields: [],
            output: ["id", "username", "first_name"],
            idempotent: true,
            run: { kind: "request", request: { method: "GET", url: `${TELEGRAM}/getMe` }, response: TELEGRAM_RESPONSE }
        }
    ]
};
