import * as fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import log from 'electron-log';
import { ApiContext } from './ApiContext';

const execFileAsync = promisify(execFile);

// The entitlement that lets the hardened-runtime game load dylibs not signed by
// EA (the dev ImGui overlay and _ctypes.dylib). Its presence means signed.
const LIBRARY_VALIDATION_ENTITLEMENT = 'com.apple.security.cs.disable-library-validation';

// Fallback install locations searched when the configured path is missing.
const CANDIDATE_APP_PATHS = ['/Applications/EA Games/The Sims 4.app', '/Applications/The Sims 4.app'];

const CODESIGN_TIMEOUT_MS = 2 * 60 * 1000;

// The game's websocket closes before its process is gone
const GAME_EXIT_POLL_MS = 2000;
const GAME_EXIT_POLLS = 30;

export type GameSigningStatus = {
  supported: boolean;
  found: boolean;
  signed: boolean;
  gameRunning: boolean;
  error?: string;
};

export class GameSigningService {
  private ctx: ApiContext;

  private inFlight?: Promise<void>;

  private lastError?: string;

  constructor(ctx: ApiContext) {
    this.ctx = ctx;
  }

  get supported(): boolean {
    return process.platform === 'darwin';
  }

  // The configured app bundle if it exists, otherwise the first candidate that
  // does, otherwise the configured path.
  private resolveGameExePath(): string {
    const configured = this.ctx.settings.gameAppPath;
    if (configured && fs.existsSync(exePathFor(configured))) {
      return exePathFor(configured);
    }
    const candidate = CANDIDATE_APP_PATHS.find((appPath) => fs.existsSync(exePathFor(appPath)));
    return exePathFor(candidate ?? configured);
  }

  // Verify the game is signed for overlay support and re-sign it if not. It never
  // kills a game the user may be playing: a running game is left alone, and the
  // mod's socket closing brings the check back.
  async ensureSigned(): Promise<void> {
    if (!this.supported) {
      return;
    }
    await this.exclusive(() => this.signIfNeeded());
  }

  // The mod's socket closing is the first sign that a game which started unsigned has quit
  async ensureSignedAfterGameCloses(): Promise<void> {
    if (!this.supported) {
      return;
    }
    for (let poll = 0; poll < GAME_EXIT_POLLS && (await this.isGameRunning()); poll += 1) {
      await new Promise((resolve) => {
        setTimeout(resolve, this.gameExitPollMs);
      });
    }
    await this.ensureSigned();
  }

  gameExitPollMs = GAME_EXIT_POLL_MS;

  async status(): Promise<GameSigningStatus> {
    if (!this.supported) {
      return { supported: false, found: false, signed: false, gameRunning: false };
    }
    const gameExePath = this.resolveGameExePath();
    const found = fs.existsSync(gameExePath);
    return {
      supported: true,
      found,
      signed: found && (await this.isSigned(gameExePath)),
      gameRunning: await this.isGameRunning(),
      error: this.lastError,
    };
  }

  // Two re-signs at once would race on the swap
  private exclusive(task: () => Promise<void>): Promise<void> {
    if (!this.inFlight) {
      this.inFlight = (async () => {
        try {
          await task();
          this.lastError = undefined;
        } catch (error) {
          this.lastError = error instanceof Error ? error.message : String(error);
          throw error;
        } finally {
          this.inFlight = undefined;
        }
      })();
    }
    return this.inFlight;
  }

  private async signIfNeeded(): Promise<void> {
    const gameExePath = this.resolveGameExePath();
    if (!fs.existsSync(gameExePath)) {
      log.info(`Skipping game signature check, The Sims 4 executable not found at ${gameExePath}`);
      return;
    }

    if (await this.isSigned(gameExePath)) {
      log.info('Game is already signed for overlay support');
      return;
    }

    if (await this.isGameRunning()) {
      log.warn('Game is not signed for overlay support, but The Sims 4 is running. Re-signing when the game closes.');
      return;
    }

    log.info('Game is not signed for overlay support, re-signing');
    await this.writeSignature(gameExePath);
  }

  // Re-sign the game exe ad-hoc with the overlay entitlements. No-op off macOS.
  // Idempotent. Kills a running game first, so this is meant for the mod
  // install/update flow (which expects the game to be closed).
  async signGame(): Promise<void> {
    if (!this.supported) {
      return;
    }

    const gameExePath = this.resolveGameExePath();
    if (!fs.existsSync(gameExePath)) {
      log.info(`Skipping game re-sign, The Sims 4 executable not found at ${gameExePath}`);
      return;
    }

    await this.exclusive(async () => {
      await this.killGameIfRunning();
      await this.writeSignature(gameExePath);
    });
  }

  private async writeSignature(gameExePath: string): Promise<void> {
    const backupPath = `${gameExePath}.original`;
    if (!fs.existsSync(backupPath)) {
      log.info(`Backing up original game exe to ${backupPath}`);
      fs.copyFileSync(gameExePath, backupPath);
    }

    const entitlementsPath = this.ctx.getAssetPath('game-entitlements.mac.plist');
    log.info(`Re-signing ${gameExePath} ad-hoc with entitlements ${entitlementsPath}`);

    // Signing the exe in place makes codesign seal the whole app bundle. That reads
    // gigabytes of game data and fails on update files the EA App leaves behind.
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentient-sims-signing-'));
    const signedCopy = path.join(workDir, path.basename(gameExePath));
    const stagedExePath = `${gameExePath}.${path.basename(workDir)}`;
    try {
      await fs.promises.copyFile(gameExePath, signedCopy);
      await runCodesign([
        '--force',
        '--sign',
        '-',
        '--preserve-metadata=identifier',
        '--entitlements',
        entitlementsPath,
        '--options',
        'runtime',
        signedCopy,
      ]);
      if (!(await this.isSigned(signedCopy))) {
        throw new Error('codesign finished, but the signed copy is missing the overlay entitlement');
      }
      await fs.promises.copyFile(signedCopy, stagedExePath);
      await fs.promises.rename(stagedExePath, gameExePath);
    } finally {
      fs.rmSync(stagedExePath, { force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
    if (!(await this.isSigned(gameExePath))) {
      throw new Error(`The signed copy was swapped in, but ${gameExePath} is still missing the overlay entitlement`);
    }
    log.info('Game re-signed for overlay support');
  }

  private async isSigned(gameExePath: string): Promise<boolean> {
    try {
      // codesign writes the entitlements dump to stderr; -entitlements - streams
      // the XML plist so we can string-match the entitlement key.
      const { stdout, stderr } = await runCodesign(['-d', '--entitlements', '-', gameExePath]);
      return `${stdout}${stderr}`.includes(LIBRARY_VALIDATION_ENTITLEMENT);
    } catch (error) {
      log.error(`Failed to read game exe entitlements: ${String(error)}`);
      return false;
    }
  }

  private async isGameRunning(): Promise<boolean> {
    try {
      await execFileAsync('pgrep', ['-x', 'The Sims 4']);
      return true;
    } catch {
      // pgrep exits non-zero when no matching process is running.
      return false;
    }
  }

  private async killGameIfRunning(): Promise<void> {
    try {
      await execFileAsync('pkill', ['-x', 'The Sims 4']);
      log.info('Killed running The Sims 4 process before re-signing');
    } catch (error) {
      // pkill exits non-zero when no matching process is running; that's fine.
      log.debug(`No running The Sims 4 process to kill (${String(error)})`);
    }
  }
}

function exePathFor(gameAppPath: string): string {
  return path.join(gameAppPath, 'Contents', 'MacOS', 'The Sims 4');
}

async function runCodesign(args: string[]): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync('codesign', args, { timeout: CODESIGN_TIMEOUT_MS });
  } catch (error) {
    const { killed, stderr } = error as { killed?: boolean; stderr?: string };
    if (killed) {
      throw new Error(`codesign did not finish within ${CODESIGN_TIMEOUT_MS / 1000}s. Output: ${stderr || 'none'}`, {
        cause: error,
      });
    }
    throw error;
  }
}
