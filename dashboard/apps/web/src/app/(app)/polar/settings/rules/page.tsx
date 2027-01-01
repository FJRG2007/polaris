import { SettingsSectionPage, sectionMetadata } from "../section-page";

export const generateMetadata = () => sectionMetadata("rules");
export default function Page() {
    return <SettingsSectionPage id="rules" />;
}
