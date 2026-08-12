/**
 * True when a pid names a live process.
 *
 * EPERM means the process exists but belongs to another user — still alive. Signal 0 sends
 * nothing; it only runs the kernel's permission and existence checks, so this is cheap
 * enough to call for every session on every tick.
 */
export function processAlive(pid) {
    if (!Number.isFinite(pid) || pid <= 0)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        return err.code === 'EPERM';
    }
}
//# sourceMappingURL=proc.js.map