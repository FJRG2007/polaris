import { SettingsSectionPage, sectionMetadata } from "../section-page";

export const generateMetadata = () => sectionMetadata("quality");

export default function Page() {
    return <SettingsSectionPage id="quality" />;
}
