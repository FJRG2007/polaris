import { SettingsSectionPage, sectionMetadata } from "../section-page";

export const generateMetadata = () => sectionMetadata("api");

export default function Page() {
    return <SettingsSectionPage id="api" />;
}
