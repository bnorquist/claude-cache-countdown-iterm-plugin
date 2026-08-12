#!/usr/bin/env node
import { evaluate } from './clock.js';
import { loadConfig } from './config.js';
import { daemonStatus, runDaemon } from './daemon.js';
import { runHook, ttyFromAncestors } from './hooks.js';
import { installHooks, installStatusline, uninstallHooks, uninstallStatusline, writeDefaultConfig, writeHudLauncher, } from './install.js';
import { processAlive } from './proc.js';
import { hudPayload } from './render/hud.js';
import { listStates, readState } from './state.js';
import { newerSibling, selfVersionDir } from './version.js';
const USAGE = `cache-countdown <command>

  daemon                 run the ticker (started automatically by SessionStart)
  hook <EventName>       hook entry point: SessionStart|UserPromptSubmit|Stop|SessionEnd
  hud                    print {"label": ...} for claude-hud --extra-cmd
  status [--session ID]  show computed cache state as JSON
  doctor                 show detected environment and daemon status
  install | uninstall    wire up / remove the claude-hud statusline segment
`;
/**
 * Resolve which session this process belongs to.
 *
 * claude-hud execs --extra-cmd with no stdin, so it cannot tell us the session id. The
 * environment is inherited from Claude Code though, so ITERM_SESSION_ID identifies the
 * pane — the same key the hooks record. This is why itermSessionId is persisted.
 */
function resolveOwnSession() {
    const itermId = process.env.ITERM_SESSION_ID;
    const states = listStates();
    if (itermId) {
        const match = states.find((s) => s.itermSessionId === itermId);
        if (match)
            return match;
    }
    const tty = ttyFromAncestors();
    if (tty) {
        const match = states.find((s) => s.tty === tty);
        if (match)
            return match;
    }
    return null;
}
async function main() {
    const [command, ...rest] = process.argv.slice(2);
    switch (command) {
        case 'daemon':
            await runDaemon();
            return;
        case 'hook': {
            const event = rest[0] ?? '';
            try {
                await runHook(event);
            }
            catch {
                // Hooks must never surface an error into the user's session.
            }
            return;
        }
        case 'hud': {
            const state = resolveOwnSession();
            if (!state)
                return; // print nothing; claude-hud renders no segment
            const payload = hudPayload(evaluate(state, loadConfig(), Date.now()));
            if (payload)
                process.stdout.write(payload);
            return;
        }
        case 'status': {
            const cfg = loadConfig();
            const idFlag = rest.indexOf('--session');
            const states = idFlag >= 0 && rest[idFlag + 1]
                ? [readState(rest[idFlag + 1])].filter((s) => s !== null)
                : listStates();
            const now = Date.now();
            process.stdout.write(`${JSON.stringify(states.map((s) => ({
                sessionId: s.sessionId,
                project: s.projectLabel,
                tty: s.tty,
                itermSessionId: s.itermSessionId,
                ownerPid: s.ownerPid,
                // False here means the daemon will reap this state file on its next tick.
                ownerAlive: s.ownerPid === null ? null : processAlive(s.ownerPid),
                ...evaluate(s, cfg, now),
            })), null, 2)}\n`);
            return;
        }
        case 'doctor': {
            const status = daemonStatus();
            process.stdout.write(`${JSON.stringify({
                itermSessionId: process.env.ITERM_SESSION_ID ?? null,
                termProgram: process.env.TERM_PROGRAM ?? null,
                detectedTty: ttyFromAncestors(),
                daemon: status,
                versionDir: selfVersionDir(import.meta.url),
                // Non-null means a running daemon is serving stale code and will hand over
                // within a minute. Null is the normal case, including any plain checkout.
                newerVersionInstalled: newerSibling(selfVersionDir(import.meta.url)),
                config: loadConfig(),
            }, null, 2)}\n`);
            return;
        }
        case 'install': {
            // Hooks come from .claude-plugin/plugin.json when installed as a plugin, so the
            // default install touches settings.json only for the claude-hud segment. --with-hooks
            // is for running from a plain checkout, without the plugin system.
            const withHooks = rest.includes('--with-hooks');
            const steps = withHooks
                ? [writeDefaultConfig(), installHooks(), writeHudLauncher(), installStatusline()]
                : [writeDefaultConfig(), writeHudLauncher(), installStatusline()];
            for (const result of steps) {
                process.stdout.write(`${result.changed ? '✓' : '·'} ${result.message}\n`);
            }
            if (!withHooks) {
                process.stdout.write('\nHooks are provided by the plugin manifest. If you are not installing this as a\n' +
                    'plugin, re-run with --with-hooks to register them in settings.json instead.\n');
            }
            process.stdout.write('\nRestart Claude Code to pick up the changes.\n');
            return;
        }
        case 'uninstall': {
            for (const result of [uninstallHooks(), uninstallStatusline()]) {
                process.stdout.write(`${result.changed ? '✓' : '·'} ${result.message}\n`);
            }
            return;
        }
        default:
            process.stdout.write(USAGE);
            process.exitCode = command ? 1 : 0;
    }
}
await main();
//# sourceMappingURL=cli.js.map