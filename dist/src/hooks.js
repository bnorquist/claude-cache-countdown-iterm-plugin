import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import { ensureDaemon } from './daemon.js';
import { tabColorResetSeq } from './render/iterm.js';
import { deleteState, patchState, readState } from './state.js';
export async function readStdin() {
    if (process.stdin.isTTY)
        return '';
    const chunks = [];
    for await (const chunk of process.stdin)
        chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
}
export function parseHookInput(raw) {
    try {
        const parsed = JSON.parse(raw);
        return typeof parsed === 'object' && parsed !== null ? parsed : {};
    }
    catch {
        return {};
    }
}
/**
 * Find the pane's tty.
 *
 * Measured: Claude Code gives hook subprocesses no controlling terminal, so `tty` and
 * `ps -o tty= -p $$` both report `??`. The `claude` process itself does hold it, so walk
 * up the parent chain and take the first ancestor with a real tty:
 *
 *   46413 34039 ??       /bin/zsh     <- this process
 *   34039 32945 ttys007  claude       <- first ancestor with a tty
 *
 * Returns null rather than guessing: writing escape sequences to a wrong device would
 * paint an unrelated pane.
 */
export function ttyFromAncestors(startPid = process.ppid, maxHops = 8) {
    let pid = startPid;
    for (let hop = 0; hop < maxHops && pid > 1; hop++) {
        let out;
        try {
            out = execFileSync('ps', ['-o', 'ppid=,tty=', '-p', String(pid)], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            }).trim();
        }
        catch {
            return null;
        }
        const parts = out.split(/\s+/).filter(Boolean);
        if (parts.length < 2)
            return null;
        const parentPid = Number.parseInt(parts[0], 10);
        const tty = parts[1];
        if (tty && tty !== '??' && tty !== '?')
            return `/dev/${tty}`;
        if (!Number.isFinite(parentPid))
            return null;
        pid = parentPid;
    }
    return null;
}
function bind(input) {
    const sessionId = input.session_id;
    if (!sessionId)
        return null;
    const patch = {
        itermSessionId: process.env.ITERM_SESSION_ID ?? null,
        transcriptPath: input.transcript_path ?? null,
        projectLabel: input.cwd ? basename(input.cwd) : '',
    };
    const tty = ttyFromAncestors();
    if (tty)
        patch.tty = tty;
    return patchState(sessionId, patch);
}
/**
 * Every handler exits 0 and prints nothing on stdout. A hook that errors or chatters
 * shows up as noise inside the user's Claude Code session, which is a worse failure than
 * a missing countdown.
 */
export async function runHook(event) {
    const input = parseHookInput(await readStdin());
    const sessionId = input.session_id;
    switch (event) {
        case 'SessionStart':
            bind(input);
            ensureDaemon();
            break;
        case 'UserPromptSubmit':
            if (sessionId) {
                bind(input);
                patchState(sessionId, { active: true, lastGrowthAt: new Date().toISOString() });
                ensureDaemon();
            }
            break;
        case 'Stop':
            if (sessionId)
                patchState(sessionId, { active: false });
            break;
        case 'SessionEnd':
            if (sessionId) {
                const state = readState(sessionId);
                // Unpaint here rather than leaving it to the daemon: the daemon may already have
                // exited, and a tab left coloured after the session is gone is a bug the user sees.
                if (state?.tty) {
                    try {
                        const { writeFileSync } = await import('node:fs');
                        writeFileSync(state.tty, tabColorResetSeq());
                    }
                    catch {
                        /* pane already gone */
                    }
                }
                deleteState(sessionId);
            }
            break;
    }
}
//# sourceMappingURL=hooks.js.map