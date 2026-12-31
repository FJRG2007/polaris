import * as core from "@polaris/core";

/** How a schedule's parts are said, in the reader's language. */
export interface CronPhrases {
    minutes: (count: number) => string;
    hours: (count: number) => string;
    hourly: (minute: number) => string;
    at: (days: string, times: string) => string;
    on: (often: string, days: string) => string;
    everyDay: string;
    workdays: string;
    each: (days: string) => string;
    monthDays: (days: string, count: number) => string;
    /** An hour and minute, on the reader's clock. */
    time: (hour: number, minute: number) => string;
    /** The name of a weekday, 0 being Sunday. */
    weekday: (day: number) => string;
    list: (items: string[]) => string;
}

/** More times or days than this read worse as words than as the expression. */
const MOST_NAMED = 4;

const sorted = (values: ReadonlySet<number>) => [...values].sort((a, b) => a - b);

/** A sentence starts with a capital whichever phrase it starts with. */
const first = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The step of a field that fires every `n` from 0 to its end, or null. */
function stepOf(values: ReadonlySet<number>, size: number): number | null {
    const step = size / values.size;
    return Number.isInteger(step) && sorted(values).every((value, index) => value === index * step)
        ? step
        : null;
}

/**
 * A cron expression in words, or null when it is not one, or says something
 * only the expression says well: some months, or days of the month together
 * with days of the week.
 */
export function cronWords(expression: string, say: CronPhrases): string | null {
    let cron: core.CronSchedule;
    try {
        cron = core.parseCron(expression);
    } catch {
        return null;
    }
    if (cron.months.size !== 12 || (!cron.anyDay && !cron.anyWeekday)) return null;

    let days = say.everyDay;
    if (!cron.anyDay) {
        if (cron.days.size > MOST_NAMED) return null;
        days = say.monthDays(say.list(sorted(cron.days).map(String)), cron.days.size);
    } else if (!cron.anyWeekday && cron.weekdays.size < 7) {
        // Monday first, whatever number Sunday has.
        const week = sorted(cron.weekdays).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
        days =
            week.join() === "1,2,3,4,5" ? say.workdays : say.each(say.list(week.map(say.weekday)));
    }
    const often = (text: string) => (days === say.everyDay ? text : say.on(text, days));

    const everyHour = cron.hours.size === 24;
    const minuteStep = stepOf(cron.minutes, 60);
    const minutes = sorted(cron.minutes);
    if (everyHour && minutes.length === 1) return often(say.hourly(minutes[0]!));
    if (everyHour && minuteStep !== null) return often(say.minutes(minuteStep));
    if (minutes.length === 1 && minutes[0] === 0 && cron.hours.size > 1) {
        const hourStep = stepOf(cron.hours, 24);
        if (hourStep !== null && hourStep < 12) return often(say.hours(hourStep));
    }
    if (minutes.length * cron.hours.size > MOST_NAMED) return null;
    const times = sorted(cron.hours).flatMap((hour) =>
        minutes.map((minute) => say.time(hour, minute))
    );
    return first(say.at(days, say.list(times)));
}
