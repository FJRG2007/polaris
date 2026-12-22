import { settingType } from "@polaris/ui";

/** The title and the one line under it that open each page of code review. */
export function PageHead({ title, description }: { title: string; description: string }) {
    return (
        <div className="flex flex-col gap-1">
            <h1 className="text-base font-semibold tracking-tight">{title}</h1>
            <p className={settingType.hint}>{description}</p>
        </div>
    );
}
