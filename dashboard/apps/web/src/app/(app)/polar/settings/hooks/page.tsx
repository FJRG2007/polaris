import { SettingsSectionPage, sectionMetadata } from "../section-page";

export const generateMetadata = () => sectionMetadata("hooks");

export default function Page() {
    return <SettingsSectionPage id="hooks" />;
}
