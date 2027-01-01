import { SettingsSectionPage, sectionMetadata } from "../section-page";

export const generateMetadata = () => sectionMetadata("access");
export default function Page() { return <SettingsSectionPage id="access" />; }
