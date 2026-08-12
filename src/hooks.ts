import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import { ensureDaemon } from './daemon.js';
import { tabColorResetSeq } from './render/iterm.js';
import { deleteState, patchState, readState } from './state.js';
import type { SessionState } from './types.js';

export interface HookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: string;
}

export async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export function parseHookInput(raw: string): HookInput {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as HookInput) : {};
  } catch {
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
 *
 * That ancestor's pid is returned alongside the device. It is the session's liveness
 * signal: while it runs the tty is still ours, and once it is gone the state file is
 * garbage the daemon must reap rather than keep painting.
 */
export interface PaneOwner {
  tty: string;
  pid: number;
}

export function paneOwner(startPid: number = process.ppid, maxHops = 8): PaneOwner | null {
  let pid = startPid;
  for (let hop = 0; hop < maxHops && pid > 1; hop++) {
    let out: string;
    try {
      out = execFileSync('ps', ['-o', 'ppid=,tty=', '-p', String(pid)], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return null;
    }
    const parts = out.split(/\s+/).filter(Boolean);
    if (parts.length < 2) return null;
    const parentPid = Number.parseInt(parts[0] as string, 10);
    const tty = parts[1] as string;
    if (tty && tty !== '??' && tty !== '?') return { tty: `/dev/${tty}`, pid };
    if (!Number.isFinite(parentPid)) return null;
    pid = parentPid;
  }
  return null;
}

export function ttyFromAncestors(startPid: number = process.ppid, maxHops = 8): string | null {
  return paneOwner(startPid, maxHops)?.tty ?? null;
}

function bind(input: HookInput): SessionState | null {
  const sessionId = input.session_id;
  if (!sessionId) return null;
  const patch: Partial<SessionState> = {
    itermSessionId: process.env.ITERM_SESSION_ID ?? null,
    transcriptPath: input.transcript_path ?? null,
    projectLabel: input.cwd ? basename(input.cwd) : '',
  };
  const owner = paneOwner();
  if (owner) {
    patch.tty = owner.tty;
    patch.ownerPid = owner.pid;
  }
  return patchState(sessionId, patch);
}

/**
 * Every handler exits 0 and prints nothing on stdout. A hook that errors or chatters
 * shows up as noise inside the user's Claude Code session, which is a worse failure than
 * a missing countdown.
 */
export async function runHook(event: string): Promise<void> {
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
      if (sessionId) patchState(sessionId, { active: false });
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
          } catch {
            /* pane already gone */
          }
        }
        deleteState(sessionId);
      }
      break;
  }
}
