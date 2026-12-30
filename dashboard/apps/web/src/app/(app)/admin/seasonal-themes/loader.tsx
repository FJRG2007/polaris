"use client";

import { paintRead } from "../paint-read";
import { NewYearAdminCard } from "./new-year-card";
import { DEFAULT_NEW_YEAR_DESIGN } from "@polaris/core";
import { CardSkeleton } from "../region-skeletons";
import { SeasonalAdminCard } from "./seasonal-card";
import { AfterPaint } from "@/components/after-paint";

export function SeasonalLoader({ revision }: { revision: number }) {
    return (
        <AfterPaint
            cacheKey="admin.seasonal"
            load={() => paintRead("seasonal")}
            revision={revision}
            skeleton={<CardSkeleton lines={2} />}
        >
            {(data) => (
                <>
                    <SeasonalAdminCard
                        initial={data.seasons}
                        calendar={data.calendar}
                        preview={data.preview}
                    />
                    <NewYearAdminCard
                        initial={data.newYear ?? DEFAULT_NEW_YEAR_DESIGN}
                        initialChip={data.countdownChip ?? true}
                    />
                </>
            )}
        </AfterPaint>
    );
}
