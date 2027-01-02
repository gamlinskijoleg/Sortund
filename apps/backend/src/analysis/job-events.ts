import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { Observable, Subject, filter, map } from "rxjs";

/**
 * Tells open event streams that a job changed. In memory: a job processed by another backend
 * instance is not announced here (production runs one).
 */
@Injectable()
export class JobEvents implements OnModuleDestroy {
    private readonly changes = new Subject<{ userId: string; jobId: string }>();

    publish(userId: string, jobId: string): void {
        this.changes.next({ userId, jobId });
    }

    /** Ids of the user's jobs as they change; completes when the backend shuts down. */
    changedJobs(userId: string): Observable<string> {
        return this.changes.pipe(
            filter((change) => change.userId === userId),
            map((change) => change.jobId)
        );
    }

    /** Ends the open streams, which would otherwise keep the HTTP server from closing. */
    onModuleDestroy(): void {
        this.changes.complete();
    }
}
