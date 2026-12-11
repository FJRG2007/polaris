/**
 * Polaris's own apps and email. Their actions are `builtin`: the server runs
 * them in-process as the automation's run-as account, through the same tool
 * calls an assistant connected to Polaris makes (`mcp:<tool>`), so the same
 * scopes, record checks and refusals apply and nothing travels over HTTP.
 *
 * Field keys match the tool's own input names; a field left empty is not sent,
 * so the tool's default applies.
 */

import * as core from "@polaris/core";
import type { PackageManifestInput } from "../registry";

const capitalized = (value: string) => value[0]!.toUpperCase() + value.slice(1);

export const POLARIS_PACKAGE: PackageManifestInput = {
    id: "polaris",
    version: "1.0.0",
    name: "Polaris",
    description: "Notes, Tasks, Chat, Calendar, Drive and Docs on this server.",
    icon: "polaris",
    category: "polaris",
    auth: { kind: "none" },
    actions: [
        {
            id: "createNote",
            version: 1,
            label: "Write a note",
            fields: [
                { key: "title", kind: "string", label: "Title", required: true, max: 200 },
                { key: "body", kind: "text", label: "Text", hint: "Markdown.", max: 20000 },
                { key: "notebookId", kind: "id", label: "Shared notebook id", hint: "Empty: your private notebook." }
            ],
            output: ["id"],
            run: { kind: "builtin", handler: "mcp:notes_create" }
        },
        {
            id: "updateNote",
            version: 1,
            label: "Change a note",
            description: "Only the fields filled in change; a new text replaces the old one.",
            fields: [
                { key: "noteId", kind: "id", label: "Note id", required: true },
                { key: "title", kind: "string", label: "Title", max: 200 },
                { key: "body", kind: "text", label: "Text", max: 20000 }
            ],
            run: { kind: "builtin", handler: "mcp:notes_update" }
        },
        {
            id: "createTask",
            version: 1,
            label: "Create a task",
            fields: [
                { key: "list", kind: "string", label: "List", hint: "Its name or id.", required: true, max: 80 },
                { key: "name", kind: "string", label: "Name", required: true, max: 200 },
                { key: "description", kind: "text", label: "Description", max: 20000 },
                {
                    key: "priority",
                    kind: "choice",
                    label: "Priority",
                    options: core.TASK_PRIORITIES.map((value) => ({ value, label: capitalized(value) }))
                },
                { key: "due", kind: "string", label: "Due", hint: "YYYY-MM-DD, or YYYY-MM-DDTHH:mm.", max: 16 },
                { key: "assignToMe", kind: "boolean", label: "Assign to the run-as account" }
            ],
            output: ["id"],
            run: { kind: "builtin", handler: "mcp:tasks_create" }
        },
        {
            id: "commentTask",
            version: 1,
            label: "Comment on a task",
            fields: [
                { key: "task", kind: "string", label: "Task", hint: "Its id or reference.", required: true, max: 100 },
                { key: "body", kind: "text", label: "Comment", required: true, max: 10000 }
            ],
            run: { kind: "builtin", handler: "mcp:tasks_comment" }
        },
        {
            id: "sendChatMessage",
            version: 1,
            label: "Send a chat message",
            description: "Sent as the run-as account.",
            fields: [
                { key: "conversationId", kind: "id", label: "Conversation id", required: true },
                { key: "body", kind: "text", label: "Message", required: true, max: 10000 }
            ],
            output: ["id"],
            run: { kind: "builtin", handler: "mcp:chat_send" }
        },
        {
            id: "createEvent",
            version: 1,
            label: "Add a calendar event",
            fields: [
                { key: "calendarId", kind: "id", label: "Calendar id", required: true },
                { key: "title", kind: "string", label: "Title", required: true, max: 500 },
                { key: "start", kind: "string", label: "Starts", hint: "YYYY-MM-DD for all day, or YYYY-MM-DDTHH:mm.", required: true, max: 16 },
                { key: "end", kind: "string", label: "Ends", hint: "The same form as the start.", required: true, max: 16 },
                { key: "timeZone", kind: "string", label: "Time zone", hint: "Empty: the calendar's own.", max: 64 },
                { key: "location", kind: "string", label: "Location", max: 1000 },
                { key: "description", kind: "text", label: "Notes", max: 20000 }
            ],
            output: ["objectId"],
            run: { kind: "builtin", handler: "mcp:calendar_create" }
        },
        {
            id: "listDrive",
            version: 1,
            label: "List a Drive folder",
            fields: [
                { key: "source", kind: "string", label: "Storage", hint: "The storage's id.", required: true, max: 200 },
                { key: "path", kind: "string", label: "Folder", hint: "Empty: the top folder.", max: 4000 },
                { key: "query", kind: "string", label: "Names matching", max: 200 }
            ],
            output: ["items"],
            idempotent: true,
            run: { kind: "builtin", handler: "mcp:drive_list" }
        },
        {
            id: "readDocument",
            version: 1,
            label: "Read a document",
            description: "The text of a Drive file: a document, a spreadsheet, a PDF.",
            fields: [
                { key: "source", kind: "string", label: "Storage", required: true, max: 200 },
                { key: "path", kind: "string", label: "Path", required: true, max: 4000 }
            ],
            idempotent: true,
            run: { kind: "builtin", handler: "mcp:read_document" }
        },
        {
            id: "createDocument",
            version: 1,
            label: "Create a document",
            description: "An empty document, spreadsheet or presentation in Docs.",
            fields: [
                {
                    key: "kind",
                    kind: "choice",
                    label: "Kind",
                    required: true,
                    options: [
                        { value: "doc", label: "Document" },
                        { value: "sheet", label: "Spreadsheet" },
                        { value: "slides", label: "Presentation" }
                    ]
                },
                { key: "title", kind: "string", label: "Title", max: 200 }
            ],
            output: ["id"],
            run: { kind: "builtin", handler: "office.create" }
        }
    ]
};

export const EMAIL_PACKAGE: PackageManifestInput = {
    id: "email",
    version: "1.0.0",
    name: "Email",
    description: "Send email from a mailbox linked in Mail.",
    icon: "mail",
    category: "messaging",
    auth: { kind: "none" },
    actions: [
        {
            id: "send",
            version: 1,
            label: "Send an email",
            fields: [
                { key: "to", kind: "text", label: "To", hint: "One address per line, or comma separated.", required: true, max: 4000, format: "list" },
                { key: "cc", kind: "text", label: "Cc", max: 4000, format: "list" },
                { key: "subject", kind: "string", label: "Subject", max: 500 },
                { key: "body", kind: "text", label: "Message", required: true, max: 20000 },
                { key: "accountId", kind: "id", label: "Mailbox id", hint: "Empty: the run-as account's first mailbox." }
            ],
            run: { kind: "builtin", handler: "email.send" }
        }
    ]
};
