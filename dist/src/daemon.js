import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from './config.js';
import { Engine } from './engine.js';
import { pidFile, stateDir } from './paths.js';
import { processAlive } from './proc.js';
import { TtySink } from './render/sink.js';
import { listStates } from './state.js';
import { newerSibling, selfVersionDir } from './version.js';
/**
 * How often the daemon looks for a newer installed version. Updates are rare and the check
 * lists a directory, so this is deliberately far slower than the tick.
 */
const UPDATE_CHECK_MS = 60_000;
/**
 * Exclusive-create pidfile, with reclaim of a stale one. A daemon killed with SIGKILL
 * leaves its pidfile behind; without the liveness check that would block every future
 * start forever.
 */
export function acquireLock() {
    mkdirSync(stateDir(), { recursive: true });
    const path = pidFile();
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const fd = openSync(path, 'wx');
            writeFileSync(fd, String(process.pid));
            closeSync(fd);
            return true;
        }
        catch {
            let existing = NaN;
            try {
                existing = Number.parseInt(readFileSync(path, 'utf8').trim(), 10);
            }
            catch {
                /* unreadable; treat as stale */
            }
            if (Number.isFinite(existing) && existing !== process.pid && processAlive(existing)) {
                return false;
            }
            try {
                unlinkSync(path);
            }
            catch {
                return false;
            }
        }
    }
    return false;
}
export function releaseLock() {
    try {
        const existing = Number.parseInt(readFileSync(pidFile(), 'utf8').trim(), 10);
        if (existing === process.pid)
            unlinkSync(pidFile());
    }
    catch {
        /* nothing to release */
    }
}
/** Launch a detached daemon from a specific cli.js. The caller must not hold the lock. */
function spawnDaemon(cliPath) {
    const child = spawn(process.execPath, [cliPath, 'daemon'], {
        detached: true,
        stdio: 'ignore',
    });
    child.unref();
}
/** Start a detached daemon if one is not already running. Called from SessionStart. */
export function ensureDaemon() {
    if (!acquireLock())
        return; // someone else holds it
    releaseLock(); // the child will take it; we only probed
    spawnDaemon(new URL('./cli.js', import.meta.url).pathname);
}
export async function runDaemon() {
    if (!acquireLock()) {
        process.stderr.write('cache-countdown: daemon already running\n');
        return;
    }
    const cfg = loadConfig();
    const sink = new TtySink();
    const engine = new Engine(cfg, sink);
    let stopping = false;
    const shutdown = () => {
        if (stopping)
            return;
        stopping = true;
        engine.clearAll(); // never leave a tab painted
        sink.closeAll();
        releaseLock();
        process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    process.on('SIGHUP', shutdown);
    let idleSince = null;
    let lastUpdateCheck = 0;
    let successor = null;
    while (!stopping) {
        const now = Date.now();
        try {
            const summary = await engine.tick(now);
            if (summary.sessions === 0) {
                idleSince ??= now;
                if (now - idleSince > cfg.idleExitSeconds * 1000)
                    break;
            }
            else {
                idleSince = null;
            }
        }
        catch (err) {
            // A bad tick must not kill the daemon; the next one may well succeed.
            process.stderr.write(`cache-countdown: tick failed: ${String(err)}\n`);
        }
        if (now - lastUpdateCheck >= UPDATE_CHECK_MS) {
            lastUpdateCheck = now;
            successor = newerSibling(selfVersionDir(import.meta.url));
            if (successor)
                break;
        }
        await new Promise((resolve) => setTimeout(resolve, cfg.tickSeconds * 1000));
    }
    if (!stopping) {
        engine.clearAll();
        sink.closeAll();
        releaseLock();
        // Hand off only after the lock is free, so the replacement can take it. It is strictly
        // newer, so it cannot see us as its own successor and bounce control back.
        if (successor)
            spawnDaemon(join(successor, 'dist', 'src', 'cli.js'));
    }
}
/** True when a live daemon holds the pidfile. */
export function daemonStatus() {
    let pid = null;
    try {
        const n = Number.parseInt(readFileSync(pidFile(), 'utf8').trim(), 10);
        if (Number.isFinite(n))
            pid = n;
    }
    catch {
        /* not running */
    }
    return {
        running: pid !== null && processAlive(pid),
        pid,
        sessions: listStates().length,
    };
}
//# sourceMappingURL=daemon.js.map