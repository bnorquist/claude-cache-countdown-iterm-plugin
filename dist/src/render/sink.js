import { closeSync, openSync, writeSync } from 'node:fs';
/**
 * Writes escape sequences to pane ttys, caching one fd per device.
 *
 * Two rules, both learned from the failure modes rather than guessed:
 *  - A vanished or unwritable tty unbinds that session instead of throwing. The daemon
 *    serves every session; one closed pane must not take down the rest.
 *  - Identical output is never rewritten (see Painter). With several sessions open this is
 *    the difference between silence and writing to every tty every second, forever.
 */
export class TtySink {
    fds = new Map();
    dead = new Set();
    write(tty, data) {
        if (this.dead.has(tty))
            return false;
        try {
            let fd = this.fds.get(tty);
            if (fd === undefined) {
                fd = openSync(tty, 'w');
                this.fds.set(tty, fd);
            }
            writeSync(fd, data);
            return true;
        }
        catch {
            this.close(tty);
            this.dead.add(tty);
            return false;
        }
    }
    isDead(tty) {
        return this.dead.has(tty);
    }
    close(tty) {
        const fd = this.fds.get(tty);
        if (fd !== undefined) {
            try {
                closeSync(fd);
            }
            catch {
                /* ignore */
            }
            this.fds.delete(tty);
        }
    }
    closeAll() {
        for (const tty of [...this.fds.keys()])
            this.close(tty);
    }
}
/** Test double: records writes instead of touching a device. */
export class MemorySink {
    writes = [];
    /** Devices that reject writes, mirroring TtySink's behaviour for a vanished pane. */
    dead = new Set();
    write(tty, data) {
        if (this.dead.has(tty))
            return false;
        this.writes.push({ tty, data });
        return true;
    }
    isDead(tty) {
        return this.dead.has(tty);
    }
    close() { }
    closeAll() { }
    dataFor(tty) {
        return this.writes.filter((w) => w.tty === tty).map((w) => w.data).join('');
    }
}
//# sourceMappingURL=sink.js.map