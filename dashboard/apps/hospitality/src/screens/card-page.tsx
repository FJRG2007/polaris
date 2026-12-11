/**
 * `/hospitality-link/c/<token>`: a customer's loyalty card, opened from the
 * link the venue gave them or their receipt. No sign-in: the token is the
 * only key, and it opens this one card - its code, as a QR to show at the
 * till, and the balance - and nothing else. Printable. Limited per address,
 * since anybody can ask.
 */

import { host } from "@polaris/app-host";
import { CardQr } from "./card-qr";
import { hospitalityT } from "../lib/i18n";
import { readCard } from "../lib/customers";
import { PrintPageButton } from "./print-page-button";

/** Card pages one address may open per minute. */
const PER_MINUTE = 30;

async function allowed(): Promise<boolean> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    return (await host.rateLimitService.rateLimit(`hospitality.card:${ip}`, PER_MINUTE, 60_000)).ok;
}

export async function CardPage({ token }: { token: string }) {
    const t = await hospitalityT();
    if (!(await allowed())) return <Gone title={t("receipt.slowTitle")} body={t("receipt.slow")} />;
    const card = await readCard(token);
    if (!card) return <Gone title={t("card.goneTitle")} body={t("card.gone")} />;
    return (
        <main className="flex min-h-dvh justify-center bg-muted/40 px-4 py-6 print:bg-background print:p-0">
            <div className="flex w-full max-w-sm min-w-0 flex-col items-center gap-4">
                <article className="flex w-full min-w-0 flex-col items-center gap-3 rounded-lg border bg-background p-6 text-center shadow-sm print:shadow-none">
                    <h1 className="text-lg font-semibold">{t("card.title")}</h1>
                    {card.name ? <p className="max-w-full truncate text-base">{card.name}</p> : null}
                    <CardQr value={card.code} />
                    <p className="font-mono text-2xl tracking-widest" data-testid="card-code">{card.code}</p>
                    <p className="text-sm text-muted-foreground">{t("card.show")}</p>
                    {card.unit ? (
                        <p className="text-base font-semibold" data-testid="card-balance">
                            {card.unit === "points" ? t("loyalty.yourPoints", { count: card.balance }) : t("loyalty.yourStamps", { count: card.balance, target: card.target })}
                        </p>
                    ) : null}
                </article>
                <PrintPageButton label={t("card.print")} />
            </div>
        </main>
    );
}

function Gone({ title, body }: { title: string; body: string }) {
    return (
        <main className="flex min-h-dvh items-center justify-center bg-background px-4">
            <div className="flex max-w-sm min-w-0 flex-col gap-2 text-center">
                <h1 className="text-lg font-semibold">{title}</h1>
                <p className="text-sm text-muted-foreground">{body}</p>
            </div>
        </main>
    );
}
