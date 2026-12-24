import { CreateInitialSchema1750600000000 } from "./migrations/1750600000000-CreateInitialSchema";
import { AddAnalysisLibraryAdmin1764000000000 } from "./migrations/1764000000000-AddAnalysisLibraryAdmin";
import { AddLoginLockout1764500000000 } from "./migrations/1764500000000-AddLoginLockout";
import { AddNameLookups1765000000000 } from "./migrations/1765000000000-AddNameLookups";
import { AddJobNameHints1765000000001 } from "./migrations/1765000000001-AddJobNameHints";
import { AddSessionDevices1766000000000 } from "./migrations/1766000000000-AddSessionDevices";
import { DropDuplicateUsersEmailIndex1767000000000 } from "./migrations/1767000000000-DropDuplicateUsersEmailIndex";
import { AddSyncServerTime1768000000000 } from "./migrations/1768000000000-AddSyncServerTime";
import { DescribeModelDatasets1769000000000 } from "./migrations/1769000000000-DescribeModelDatasets";

/**
 * Every migration, oldest first. Listed as classes instead of a file glob so that TypeORM does not
 * `require()` source files itself: that works only for compiled JavaScript, not in Vitest.
 * A new file in `migrations/` must be added here (`test/migrations.spec.ts` checks it).
 */
export const MIGRATIONS = [
    CreateInitialSchema1750600000000,
    AddAnalysisLibraryAdmin1764000000000,
    AddLoginLockout1764500000000,
    AddNameLookups1765000000000,
    AddJobNameHints1765000000001,
    AddSessionDevices1766000000000,
    DropDuplicateUsersEmailIndex1767000000000,
    AddSyncServerTime1768000000000,
    DescribeModelDatasets1769000000000,
];
