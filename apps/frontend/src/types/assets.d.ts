/** Metro turns an imported image into an asset id that `Image` and `resolveAssetSource` accept. */
declare module "*.png" {
    import type { ImageRequireSource } from "react-native";

    const source: ImageRequireSource;
    export default source;
}
