import { homedir } from 'node:os';
import { join } from 'node:path';
/** Honours CLAUDE_CONFIG_DIR so tests can run against a throwaway home. */
export function claudeDir() {
    return process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}
export function stateDir() {
    return join(claudeDir(), 'state');
}
export function stateFile(sessionId) {
    return join(stateDir(), `cache-timer-${sessionId}.json`);
}
export function configFile() {
    return join(claudeDir(), 'cache-countdown.json');
}
export function pidFile() {
    return join(stateDir(), 'cache-countdown.pid');
}
export function settingsFile() {
    return join(claudeDir(), 'settings.json');
}
/** cache-timer-<uuid>.json -> <uuid>; null for anything else in the directory. */
export function sessionIdFromStateFilename(name) {
    const m = /^cache-timer-(.+)\.json$/.exec(name);
    return m && m[1] ? m[1] : null;
}
//# sourceMappingURL=paths.js.map