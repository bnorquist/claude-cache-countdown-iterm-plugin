import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync, closeSync } from 'node:fs';
import { loadConfig } from './config.js';
import { Engine } from './engine.js';
import { pidFile, stateDir } from './paths.js';
import { TtySink } from './render/sink.js';
import { listStates } from './state.js';
function processAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        // EPERM means it exists but belongs to someone else — still alive.
        return err.code === 'EPERM';
    }
}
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
/** Start a detached daemon if one is not already running. Called from SessionStart. */
export function ensureDaemon() {
    if (!acquireLock())
        return; // someone else holds it
    releaseLock(); // the child will take it; we only probed
    const child = spawn(process.execPath, [new URL('./cli.js', import.meta.url).pathname, 'daemon'], {
        detached: true,
        stdio: 'ignore',
    });
    child.unref();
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
        await new Promise((resolve) => setTimeout(resolve, cfg.tickSeconds * 1000));
    }
    if (!stopping) {
        engine.clearAll();
        sink.closeAll();
        releaseLock();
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