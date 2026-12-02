import { closeSync, openSync, writeSync } from 'node:fs';

/**
 * Writes escape sequences to pane ttys, caching one fd per device.
 *
 * Three rules, all learned from the failure modes rather than guessed:
 *  - A vanished or unwritable tty unbinds that session instead of throwing. The daemon
 *    serves every session; one closed pane must not take down the rest.
 *  - "Dead" is not forever. macOS frees a tty name once every fd on it is closed, and the
 *    next pane it opens gets that name back. The caller revives a device when a new session
 *    binds it (see Painter); without that, the new pane is never painted for the life of
 *    the daemon, which can be days.
 *  - Identical output is never rewritten (see Painter). With several sessions open this is
 *    the difference between silence and writing to every tty every second, forever.
 */
export class TtySink {
  private fds = new Map<string, number>();
  private dead = new Set<string>();

  write(tty: string, data: string): boolean {
    if (this.dead.has(tty)) return false;
    try {
      let fd = this.fds.get(tty);
      if (fd === undefined) {
        fd = openSync(tty, 'w');
        this.fds.set(tty, fd);
      }
      writeSync(fd, data);
      return true;
    } catch {
      this.close(tty);
      this.dead.add(tty);
      return false;
    }
  }

  isDead(tty: string): boolean {
    return this.dead.has(tty);
  }

  /** Forget that a device failed, so the next write opens it again. */
  revive(tty: string): void {
    this.close(tty);
    this.dead.delete(tty);
  }

  close(tty: string): void {
    const fd = this.fds.get(tty);
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
      this.fds.delete(tty);
    }
  }

  closeAll(): void {
    for (const tty of [...this.fds.keys()]) this.close(tty);
  }
}

/** Test double: records writes instead of touching a device. */
export class MemorySink {
  writes: Array<{ tty: string; data: string }> = [];
  /** Devices that reject writes, mirroring TtySink's behaviour for a vanished pane. */
  dead = new Set<string>();

  write(tty: string, data: string): boolean {
    if (this.dead.has(tty)) return false;
    this.writes.push({ tty, data });
    return true;
  }

  isDead(tty: string): boolean {
    return this.dead.has(tty);
  }

  revive(tty: string): void {
    this.dead.delete(tty);
  }

  /** Devices closed by the caller, so tests can check that fds are released. */
  closed: string[] = [];

  close(tty: string): void {
    this.closed.push(tty);
  }
  closeAll(): void {}

  dataFor(tty: string): string {
    return this.writes.filter((w) => w.tty === tty).map((w) => w.data).join('');
  }
}

export interface Sink {
  write(tty: string, data: string): boolean;
  isDead(tty: string): boolean;
  revive(tty: string): void;
  close(tty: string): void;
  closeAll(): void;
}
