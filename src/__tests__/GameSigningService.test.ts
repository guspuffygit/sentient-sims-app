import * as fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiContext } from 'main/sentient-sims/services/ApiContext';
import { GameSigningService } from 'main/sentient-sims/services/GameSigningService';

type ExecCallback = (error: Error | null, result?: { stdout: string; stderr: string }) => void;

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFile,
}));

const ENTITLEMENT = 'com.apple.security.cs.disable-library-validation';

describe('GameSigningService', () => {
  const realPlatform = process.platform;
  let appPath: string;
  let macOsDir: string;
  let exePath: string;
  let signedPaths: string[];
  let signError: Error | undefined;
  let gameRunningChecks: boolean[];

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    appPath = fs.mkdtempSync(path.join(os.tmpdir(), 'game-signing-test-'));
    macOsDir = path.join(appPath, 'Contents', 'MacOS');
    exePath = path.join(macOsDir, 'The Sims 4');
    fs.mkdirSync(macOsDir, { recursive: true });
    fs.writeFileSync(exePath, 'ea-signed', { mode: 0o755 });
    signedPaths = [];
    signError = undefined;
    gameRunningChecks = [];

    execFile.mockImplementation((command: string, args: string[], ...rest: unknown[]) => {
      const callback = rest.at(-1) as ExecCallback;
      if (command === 'pgrep' && gameRunningChecks.shift()) {
        callback(null, { stdout: '1234', stderr: '' });
        return;
      }
      if (command !== 'codesign') {
        callback(new Error('no matching process'));
        return;
      }
      const target = args[args.length - 1];
      if (args.includes('--sign')) {
        signedPaths.push(target);
        if (signError) {
          callback(signError);
          return;
        }
        fs.writeFileSync(target, ENTITLEMENT);
      }
      callback(null, { stdout: fs.readFileSync(target, 'utf8'), stderr: '' });
    });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
    fs.rmSync(appPath, { recursive: true, force: true });
    execFile.mockReset();
  });

  function service() {
    return new GameSigningService({
      settings: { gameAppPath: appPath },
      getAssetPath: (name: string) => name,
    } as unknown as ApiContext);
  }

  it('signs a copy outside the app bundle and swaps it in', async () => {
    await service().ensureSigned();

    expect(signedPaths).toHaveLength(1);
    expect(signedPaths[0].startsWith(appPath)).toBe(false);
    expect(fs.existsSync(path.dirname(signedPaths[0]))).toBe(false);
    expect(fs.readFileSync(exePath, 'utf8')).toBe(ENTITLEMENT);
    expect(fs.statSync(exePath).mode & 0o111).toBe(0o111);
    expect(fs.readdirSync(macOsDir).sort()).toEqual(['The Sims 4', 'The Sims 4.original']);

    await service().ensureSigned();
    expect(signedPaths).toHaveLength(1);
  });

  it('leaves the game untouched and reports a codesign that never finishes', async () => {
    signError = Object.assign(new Error('Command failed'), { killed: true, stderr: 'replacing existing signature' });

    await expect(service().signGame()).rejects.toThrow(
      'codesign did not finish within 120s. Output: replacing existing signature',
    );

    expect(fs.readFileSync(exePath, 'utf8')).toBe('ea-signed');
    expect(fs.readdirSync(macOsDir).sort()).toEqual(['The Sims 4', 'The Sims 4.original']);
    expect(fs.existsSync(path.dirname(signedPaths[0]))).toBe(false);
  });

  it('leaves a running game alone and signs once it has closed', async () => {
    const signing = service();
    signing.gameExitPollMs = 1;

    gameRunningChecks = [true];
    await signing.ensureSigned();
    expect(signedPaths).toHaveLength(0);
    gameRunningChecks = [true];
    expect(await signing.status()).toEqual({ supported: true, found: true, signed: false, gameRunning: true });

    gameRunningChecks = [true, true, false];
    await signing.ensureSignedAfterGameCloses();
    expect(signedPaths).toHaveLength(1);
    expect(await signing.status()).toEqual({ supported: true, found: true, signed: true, gameRunning: false });
  });

  it('runs one re-sign for overlapping requests and keeps the failure for the status', async () => {
    const signing = service();
    await Promise.all([signing.ensureSigned(), signing.ensureSigned()]);
    expect(signedPaths).toHaveLength(1);

    fs.writeFileSync(exePath, 'ea-signed', { mode: 0o755 });
    signError = new Error('codesign refused');
    await expect(signing.ensureSigned()).rejects.toThrow('codesign refused');
    expect((await signing.status()).error).toBe('codesign refused');
  });
});
