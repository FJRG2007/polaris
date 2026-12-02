/** Code: the pull requests waiting on your review, across every repository. */

import { PageHeader } from "@polaris/ui";
import { ago } from "../fixtures/people";
import { Chrome } from "../runtime/chrome";
import { CodeView } from "@/app/(app)/code/code-view";
import type { CodeItem } from "@/lib/code/code-service";
import { defineScene, type SceneContext } from "../runtime/scene";
import { useTranslations } from "@/components/i18n/i18n-provider";

function work(ctx: SceneContext): CodeItem[] {
    const item = (
        n: number,
        repo: string,
        title: string,
        author: string,
        minutes: number,
        more: Partial<CodeItem> = {}
    ): CodeItem => ({
        id: 9000 + n,
        number: 100 + n * 7,
        kind: "pr",
        title,
        repo,
        authorLogin: author,
        authorAvatar: null,
        state: "open",
        comments: 0,
        labels: [],
        updatedAt: ago(ctx.now, minutes),
        url: `https://github.com/${repo}/pull/${100 + n * 7}`,
        ...more
    });
    return [
        item(1, "acme/shop", ctx.say("Checkout keeps the basket after a failed payment", "El pago fallido ya no vacía la cesta"), "maria-dev", 12, {
            comments: 4,
            labels: [{ name: "bug", color: "d73a4a" }]
        }),
        item(2, "acme/shop", ctx.say("Search suggests products while you type", "El buscador sugiere productos mientras escribes"), "leo-k", 55, {
            comments: 2,
            labels: [{ name: "feature", color: "0e8a16" }]
        }),
        item(3, "acme/wiki", ctx.say("Upgrade the editor to the new major", "Actualiza el editor a la nueva versión"), "renovate-bot", 180, {
            labels: [{ name: "dependencies", color: "0366d6" }]
        }),
        item(4, "acme/api", ctx.say("Rate limit the export endpoint per account", "Limita la exportación por cuenta"), "sara-m", 320, {
            state: "draft",
            comments: 1
        }),
        item(5, "acme/infra", ctx.say("Nightly backups also copy the uploads volume", "Las copias nocturnas incluyen el volumen de subidas"), "maria-dev", 1440, {
            comments: 6,
            labels: [{ name: "ops", color: "fbca04" }]
        })
    ];
}

/** The page `/code` draws. */
function Code() {
    const t = useTranslations("code");
    return (
        <>
            <PageHeader title={t("page.title")} description={t("page.description")} />
            <CodeView />
        </>
    );
}

export const code = defineScene({
    id: "code",
    path: "/code",
    actions: (ctx) => ({
        listWorkAction: () => ({ items: work(ctx) })
    }),
    render: () => (
        <Chrome>
            <Code />
        </Chrome>
    )
});
