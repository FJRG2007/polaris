/**
 * What the share dialog answers when a share is refused, in the reader's
 * language: the schema says which field is wrong and the writer says why, and
 * neither carries a sentence of its own.
 */

import * as core from "@polaris/core";
import { expect, it, vi } from "vitest";
import { translatorFor } from "@/lib/i18n/translate";

let locale: core.Locale = "es-ES";
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async (namespace: "drive") => translatorFor(locale, namespace)
}));
vi.mock("@/lib/external-sharing", () => ({ SharingBlockedError: class extends Error {} }));

const { shareFormRefusal, sharingRefusal } = await import("@/lib/external-sharing-message");
const { DriveGrantRefused } = await import("@/lib/drive/grant-refusal");

const base = { connectionId: "c", path: "p", role: "viewer" as const };
const ID = "33333333-3333-4333-8333-333333333333";

async function words(result: {
    success: boolean;
    error?: Parameters<typeof shareFormRefusal>[0];
}): Promise<string> {
    expect(result.success).toBe(false);
    return shareFormRefusal(result.error!);
}

it("words every field the forms can get wrong", async () => {
    const invite = core.inviteByEmailInputSchema;
    const share = core.shareItemInputSchema;
    const cases = [
        [invite.safeParse({ ...base, email: "nope" }), "Correo no válido", "Enter a valid email"],
        [
            share.safeParse({ ...base, principalType: "org", principalId: "nope" }),
            "Elige con quién compartirlo",
            "Choose who to share it with"
        ],
        [
            share.safeParse({
                ...base,
                principalType: "org",
                principalId: ID,
                note: "x".repeat(core.DRIVE_GRANT_NOTE_MAX + 1)
            }),
            `La nota es muy larga. Usa como máximo ${core.DRIVE_GRANT_NOTE_MAX} caracteres.`,
            `That note is too long. Use at most ${core.DRIVE_GRANT_NOTE_MAX} characters.`
        ],
        [
            share.safeParse({ ...base, role: "owner", principalType: "org", principalId: ID }),
            "Eso no se puede compartir",
            "That is not something to share"
        ]
    ] as const;
    for (const [result, spanish, english] of cases) {
        locale = "es-ES";
        expect(await words(result)).toBe(spanish);
        locale = "en-US";
        expect(await words(result)).toBe(english);
    }
});

it("words every reason a rule is refused, and leaves any other error to its caller", async () => {
    locale = "es-ES";
    expect(await sharingRefusal(new DriveGrantRefused("principalGone"))).toBe(
        "Esa persona, grupo u organización ya no existe"
    );
    for (const problem of ["noAction", "noPrincipal", "noteTooLong", "alreadyYours"] as const)
        expect(await sharingRefusal(new DriveGrantRefused(problem))).not.toMatch(
            /refused|errors\./
        );
    expect(await sharingRefusal(new Error("connection reset"))).toBeNull();
});
