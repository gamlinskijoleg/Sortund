/**
 * A session may end the user's other sessions only once it is a full day old. Someone who has just
 * signed in with a stolen password therefore cannot sign the owner out of their own devices.
 */
export const SESSION_MANAGE_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/** When a session created at `createdAt` may start ending other sessions. */
export function manageableFrom(createdAt: Date): Date {
    return new Date(createdAt.getTime() + SESSION_MANAGE_MIN_AGE_MS);
}

export function canManageSessions(createdAt: Date, now: Date): boolean {
    return now.getTime() >= manageableFrom(createdAt).getTime();
}
