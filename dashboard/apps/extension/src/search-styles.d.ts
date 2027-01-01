/** The previews' element picker, built by `scripts/element-picker.mjs`. */
declare module "virtual:element-picker" {
    const install: () => void;
    export default install;
}

/** The launcher's stylesheet, built by `scripts/search-styles.mjs`. */
declare module "virtual:search-styles" {
    const css: string;
    export default css;
}
