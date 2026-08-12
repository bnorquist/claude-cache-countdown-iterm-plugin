import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
/** Bare dotted numbers only. Anything else is a checkout directory, not a cache version. */
const VERSION_NAME = /^\d+(?:\.\d+)*$/;
export function parseVersion(name) {
    if (!VERSION_NAME.test(name))
        return null;
    return name.split('.').map(Number);
}
/** Component-wise numeric compare, so 0.10.0 beats 0.2.0 where a string sort would not. */
export function compareVersions(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const diff = (a[i] ?? 0) - (b[i] ?? 0);
        if (diff !== 0)
            return diff;
    }
    return 0;
}
/**
 * The version directory the calling module lives in.
 *
 * The plugin cache lays releases out as `<cache>/<marketplace>/<plugin>/<version>/dist/src/*.js`,
 * so the version directory is two levels above the containing `dist/src`.
 */
export function selfVersionDir(moduleUrl) {
    return resolve(dirname(fileURLToPath(moduleUrl)), '..', '..');
}
/**
 * Path to a strictly newer installed version of this plugin, or null.
 *
 * `claude plugin update` unpacks the new version beside the old one and rewrites the manifest,
 * but it cannot touch a process that is already running. The daemon is the only long-lived
 * process here, so without this check an update leaves it serving old code until the machine
 * reboots — hooks and slash commands pick up the new version immediately, which makes the
 * mismatch especially confusing to diagnose.
 *
 * Returns null when the code is not running from the plugin cache at all: in a plain checkout
 * the directory is a repo name rather than a version, and its siblings are unrelated repos.
 */
export function newerSibling(selfDir) {
    const selfVersion = parseVersion(basename(selfDir));
    if (!selfVersion)
        return null;
    const parent = dirname(selfDir);
    let entries;
    try {
        entries = readdirSync(parent);
    }
    catch {
        return null;
    }
    let best = null;
    for (const entry of entries) {
        const version = parseVersion(entry);
        if (!version || compareVersions(version, selfVersion) <= 0)
            continue;
        const candidate = join(parent, entry);
        // A half-unpacked version must not be handed control; it would exit and leave nothing.
        if (!existsSync(join(candidate, 'dist', 'src', 'cli.js')))
            continue;
        if (!best || compareVersions(version, best.version) > 0)
            best = { version, path: candidate };
    }
    return best?.path ?? null;
}
//# sourceMappingURL=version.js.map