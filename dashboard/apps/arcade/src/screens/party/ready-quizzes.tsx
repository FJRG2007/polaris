"use client";

/** Ready-made quizzes: pick the categories and how many questions, then play
 *  them any way a quiz of one's own is played. */

import { useState } from "react";
import { useArcadeT } from "../i18n";
import { hostUi } from "@polaris/app-host/client";
import { LanguagePick } from "../kit/party/language-pick";
import { Button, Card, CardBody } from "@polaris/ui";
import { MonitorSmartphone, Tv, Users } from "lucide-react";
import { CATEGORIES, type BuiltInCategory } from "../../lib/party/trivia/options";
import { READY_COUNTS, type ReadyQuiz } from "../../lib/party/trivia/ready-options";

export function ReadyQuizzes({
    together,
    busy,
    onOpen,
    onLocal
}: {
    together: boolean;
    busy: boolean;
    onOpen: (play: boolean, ready: ReadyQuiz) => void;
    onLocal: (ready: ReadyQuiz) => void;
}) {
    const t = useArcadeT();
    const [chosen, setChosen] = useState<readonly BuiltInCategory[]>(CATEGORIES);
    const [count, setCount] = useState<number>(READY_COUNTS[0]);
    const locale = hostUi.i18nProvider.useLocale();
    const [language, setLanguage] = useState<"en" | "es">(locale.startsWith("es") ? "es" : "en");
    const label = (category: BuiltInCategory) => t(`party.trivia.categories.${category}` as never);
    const title =
        chosen.length === CATEGORIES.length
            ? t("party.readyMade.everything")
            : chosen.map(label).join(", ").slice(0, 80);
    const wish: ReadyQuiz = { categories: [...chosen], count, title, language };
    const toggle = (category: BuiltInCategory) =>
        setChosen((now) =>
            now.includes(category)
                ? now.filter((each) => each !== category)
                : CATEGORIES.filter((each) => each === category || now.includes(each))
        );
    const none = chosen.length === 0;

    return (
        <section className="flex min-w-0 flex-col gap-3">
            <h2 className="font-semibold">{t("party.readyMade.title")}</h2>
            <Card>
                <CardBody className="flex min-w-0 flex-col gap-3">
                    <LanguagePick
                        words={false}
                        value={language}
                        onChange={(next) => setLanguage(next === "es" ? "es" : "en")}
                    />
                    <div className="flex flex-wrap gap-2" role="group" aria-label={t("party.readyMade.categories")}>
                        {CATEGORIES.map((category) => (
                            <Button
                                key={category}
                                size="sm"
                                variant={chosen.includes(category) ? "primary" : "outline"}
                                aria-pressed={chosen.includes(category)}
                                onClick={() => toggle(category)}
                            >
                                {label(category)}
                            </Button>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("party.readyMade.count")}>
                        <span className="text-sm text-muted-foreground">{t("party.readyMade.count")}</span>
                        {READY_COUNTS.map((each) => (
                            <Button
                                key={each}
                                size="sm"
                                variant={count === each ? "primary" : "outline"}
                                aria-pressed={count === each}
                                onClick={() => setCount(each)}
                            >
                                {each}
                            </Button>
                        ))}
                    </div>
                    {none && <p className="text-sm text-muted-foreground">{t("party.readyMade.pick")}</p>}
                    <div className="flex flex-wrap gap-2">
                        <Button
                            size="sm"
                            disabled={!together || busy || none}
                            title={t("party.modes.screen.body")}
                            onClick={() => onOpen(false, wish)}
                        >
                            <Tv className="h-4 w-4" aria-hidden />
                            {t("party.modes.screen.title")}
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={!together || busy || none}
                            title={t("party.modes.online.body")}
                            onClick={() => onOpen(true, wish)}
                        >
                            <MonitorSmartphone className="h-4 w-4" aria-hidden />
                            {t("party.modes.online.title")}
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={busy || none}
                            title={t("party.modes.local.body")}
                            onClick={() => onLocal(wish)}
                        >
                            <Users className="h-4 w-4" aria-hidden />
                            {t("party.modes.local.title")}
                        </Button>
                    </div>
                </CardBody>
            </Card>
        </section>
    );
}
