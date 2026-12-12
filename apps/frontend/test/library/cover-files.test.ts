import { coverExtension, unusedCoverFiles } from "../../src/library/cover-files";

describe("unusedCoverFiles", () => {
    const dir = "file:///data/user/0/com.sortund/files/playlist-covers";

    it("keeps the covers playlists use and returns the rest", () => {
        const files = [`${dir}/a_1.jpg`, `${dir}/a_2.jpg`, `${dir}/b_1.png`];
        expect(unusedCoverFiles(files, [`${dir}/a_2.jpg`, undefined, `${dir}/b_1.png`])).toEqual([
            `${dir}/a_1.jpg`,
        ]);
    });

    it("matches a stored URI with a different number of slashes after file:", () => {
        const stored = "file://data/user/0/com.sortund/files/playlist-covers/a_1.jpg";
        expect(unusedCoverFiles([`${dir}/a_1.jpg`], [stored])).toEqual([]);
    });

    it("returns every file when no playlist has a cover", () => {
        expect(unusedCoverFiles([`${dir}/a_1.jpg`], [undefined])).toEqual([`${dir}/a_1.jpg`]);
    });
});

describe("coverExtension", () => {
    it("keeps the picked image type", () => {
        expect(coverExtension("file:///cache/ImagePicker/x.PNG")).toBe("png");
        expect(coverExtension("file:///cache/ImagePicker/x.jpeg")).toBe("jpeg");
    });

    it("falls back to jpg for URIs without a known extension", () => {
        expect(coverExtension("content://media/external/images/media/42")).toBe("jpg");
    });
});
