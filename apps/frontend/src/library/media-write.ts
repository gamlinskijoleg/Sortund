import { requireOptionalNativeModule } from "expo";

/** Native module from modules/media-write (Android 11+ MediaStore write requests). */
type MediaWriteModule = {
    isSupported(): boolean;
    hasWriteAccess(assetId: string): boolean;
    requestWriteAccess(assetIds: string[]): Promise<boolean>;
    writeFromFile(assetId: string, sourceUri: string): Promise<void>;
};

const native = requireOptionalNativeModule<MediaWriteModule>("SortundMediaWrite");

/** The module, or null on Android < 11 and in builds made before it existed. */
export function getMediaWrite(): MediaWriteModule | null {
    try {
        return native?.isSupported() ? native : null;
    } catch {
        return null;
    }
}
