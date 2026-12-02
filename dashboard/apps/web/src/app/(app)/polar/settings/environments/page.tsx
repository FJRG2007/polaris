import { SettingsSectionPage, sectionMetadata } from "../section-page";

export const generateMetadata = () => sectionMetadata("environments");

export default function Page() {
    return <SettingsSectionPage id="environments" />;
}
