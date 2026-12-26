/**
 * The ready-made filters beside "New filter": each saves as it is, and each
 * catches what it says and leaves an ordinary message alone.
 */

import * as core from "@polaris/core";
import { describe, expect, it } from "vitest";
import { FILTER_TEMPLATES, templateDefinition } from "@/app/(app)/mail/settings/rules/filter-templates";

const message = (change: Partial<core.MailRuleSubject>): core.MailRuleSubject => ({
    from: [{ name: "Ada", address: "ada@example.com" }],
    to: [{ name: "Me", address: "me@example.com" }],
    cc: [],
    subject: "Lunch on Friday?",
    text: "Are you free?",
    listId: "",
    hasAttachments: false,
    size: 2_000,
    headers: {},
    ...change
});

const caught = (template: (typeof FILTER_TEMPLATES)[number], change: Partial<core.MailRuleSubject>) =>
    core.mailFilterMatches(templateDefinition(template), message(change));

describe("the filter templates", () => {
    it.each(FILTER_TEMPLATES)("%s saves as it is", (template) => {
        const saved = core.mailFilterSchema.safeParse({
            name: template,
            enabled: true,
            definition: templateDefinition(template)
        });
        expect(saved.success, JSON.stringify(saved.error?.issues)).toBe(true);
    });

    it.each(FILTER_TEMPLATES)("%s leaves an ordinary message alone", (template) => {
        expect(caught(template, {})).toBe(false);
    });

    it("throws legal notices away, in English and in Spanish", () => {
        expect(caught("legal-updates", { subject: "We're updating our Privacy Policy" })).toBe(true);
        expect(caught("legal-updates", { subject: "Cambios en nuestros Términos y Condiciones" })).toBe(true);
        expect(templateDefinition("legal-updates").actions.map((step) => step.kind)).toEqual(["trash"]);
    });

    it("takes mailing lists out of the inbox", () => {
        expect(caught("mailing-lists", { listId: "news.example.com" })).toBe(true);
    });

    it("reads and files automatic replies", () => {
        expect(caught("auto-replies", { headers: { "auto-submitted": "auto-replied" } })).toBe(true);
        expect(caught("auto-replies", { headers: { "auto-submitted": "no" } })).toBe(false);
    });

    it("throws away GitHub's failed run notices only", () => {
        const github = [{ name: "GitHub", address: "notifications@github.com" }];
        expect(caught("failed-ci", { from: github, subject: "Run failed: CI - main" })).toBe(true);
        expect(caught("failed-ci", { from: github, subject: "New comment on #12" })).toBe(false);
    });
});
