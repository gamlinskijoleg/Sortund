import { createSseParser } from "../../src/utils/sse";

describe("createSseParser", () => {
    it("puts events together from arbitrary pieces of the stream", () => {
        const parse = createSseParser();
        expect(parse("\nevent: ping\nid: 1\ndata: \n\nevent: jo")).toEqual([
            { type: "ping", data: "" },
        ]);
        expect(parse('b\nid: 2\ndata: {"id":"j1"}\n')).toEqual([]);
        expect(parse("\nevent: job\nid: 3\ndata: {}\n\n")).toEqual([
            { type: "job", data: '{"id":"j1"}' },
            { type: "job", data: "{}" },
        ]);
    });

    it("keeps escaped line breaks inside the data (song lyrics)", () => {
        const data = JSON.stringify({ lyrics: "one\n\ntwo" });
        expect(createSseParser()(`event: job\ndata: ${data}\n\n`)).toEqual([{ type: "job", data }]);
    });
});
