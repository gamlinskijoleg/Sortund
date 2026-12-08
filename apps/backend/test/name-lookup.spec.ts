import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { AiWorkerClient } from "../src/ai-worker/ai-worker.client";
import { NameLookup } from "../src/analysis/entities/name-lookup.entity";
import { NameLookupService, lookupKey } from "../src/analysis/name-lookup.service";

async function setup(stored: Partial<NameLookup>[] = []) {
    const rows = new Map(stored.map((r) => [r.lookupKey, r]));
    const repo = {
        find: jest.fn(({ where }: { where: { lookupKey: { _value: string[] } } }) =>
            Promise.resolve(where.lookupKey._value.map((k) => rows.get(k)).filter(Boolean))
        ),
        create: jest.fn((r: Partial<NameLookup>) => ({ ...r, createdAt: new Date() })),
        upsert: jest.fn((list: Partial<NameLookup>[]) => {
            for (const r of list) rows.set(r.lookupKey, r);
            return Promise.resolve();
        }),
    };
    const worker = {
        lookupNames: jest.fn((items: { query: string }[]) =>
            Promise.resolve({
                results: items.map((i) =>
                    i.query.startsWith("Cannibal")
                        ? {
                              artist: "Cannibal Corpse",
                              title: "Encased in Concrete",
                              source: "ytmusic",
                          }
                        : { artist: null, title: null, source: null }
                ),
            })
        ),
    };
    // Nest's DI accepts the partial doubles; the service is typed by the container, not by a cast.
    const moduleRef = await Test.createTestingModule({
        providers: [
            NameLookupService,
            { provide: getRepositoryToken(NameLookup), useValue: repo },
            { provide: AiWorkerClient, useValue: worker },
        ],
    }).compile();
    return { service: moduleRef.get(NameLookupService), repo, worker };
}

describe("NameLookupService", () => {
    it("asks the worker once per name and serves repeats from the cache", async () => {
        const { service, worker } = await setup();
        const items = [
            { query: "Cannibal Corpse Encased in Concrete" },
            { query: "cannibal  corpse encased in concrete" },
            { query: "Тетяна" },
        ];
        const first = await service.lookup(items);
        expect(first[0]).toEqual({
            artist: "Cannibal Corpse",
            title: "Encased in Concrete",
            source: "ytmusic",
        });
        expect(first[1]).toEqual(first[0]);
        expect(first[2]).toEqual({ artist: null, title: null, source: null });
        expect(worker.lookupNames).toHaveBeenCalledTimes(1);
        expect(worker.lookupNames.mock.calls[0]![0]).toHaveLength(2);

        await service.lookup(items);
        expect(worker.lookupNames).toHaveBeenCalledTimes(1);
    });

    it("asks again about names that found nothing a month ago", async () => {
        const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
        const key = lookupKey({ query: "Тетяна" });
        const { service, worker } = await setup([
            { lookupKey: key, artist: null, title: null, source: null, createdAt: old },
        ]);
        await service.lookup([{ query: "Тетяна" }]);
        expect(worker.lookupNames).toHaveBeenCalledTimes(1);
    });

    it("keys include the split hint and the cover flag", () => {
        expect(lookupKey({ query: "A - B", artist: "A", title: "B" })).not.toBe(
            lookupKey({ query: "A - B" })
        );
        expect(lookupKey({ query: "X", isCover: true })).not.toBe(lookupKey({ query: "X" }));
    });
});
