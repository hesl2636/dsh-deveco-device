import { beforeEach, describe, expect, it } from 'vitest';
import {
  analyzeAiBurnRestartCommands,
  analyzeFlashAutoCommands,
  guardAiBurnRestartCommand,
  resetPowerCycleGuard,
} from '../src/drvport/anti-fraud.js';
import { buildAiBurnRecoveryHint } from '../src/wsl/tools.js';

const FLASH = 'skills/d21x-image-burn/scripts/d211-flash-auto.sh';
const FLASH_CMD = `bash ${FLASH} foo.img`;

function guard(sessionId: string, command: string, nowMs: number) {
  return guardAiBurnRestartCommand(sessionId, 'oh_wsl_exec', { command }, nowMs);
}

beforeEach(() => {
  resetPowerCycleGuard();
});

describe('AiBurn restart trigger parser (analyzeFlashAutoCommands / analyzeAiBurnRestartCommands)', () => {
  it('classifies default/explicit ini, uia, skip-reload and ignored modes precisely', () => {
    const modes: Array<[string, string, boolean]> = [
      [`bash ${FLASH} foo.img`, 'ini', true],
      [`bash ${FLASH} foo.img --reload-mode ini`, 'ini', true],
      [`bash ${FLASH} foo.img --reload-mode uia`, 'uia', true],
      [`bash ${FLASH} foo.img --reload-mode=uia`, 'uia', true],
      [`bash ${FLASH} foo.img --reload-mode=ini`, 'ini', true],
      [`bash ${FLASH} foo.img --skip-reload`, 'skip-reload', false],
      // In the real script SKIP_RELOAD wins over --reload-mode (no AiBurn restart).
      [`bash ${FLASH} foo.img --reload-mode uia --skip-reload`, 'skip-reload', false],
      [`bash ${FLASH} foo.img --reload-mode ini --skip-reload`, 'skip-reload', false],
      [`bash ${FLASH} --check`, 'check', false],
      [`bash ${FLASH} --check --no-serial`, 'check', false],
      [`bash ${FLASH} --set SERIAL_COM=COM5`, 'set', false],
      [`bash ${FLASH} --set AIBURN_DIR=/x/y --set SERIAL_COM=COM6`, 'set', false],
      [`bash ${FLASH} --help`, 'help', false],
      [`bash ${FLASH} -h`, 'help', false],
      [`FLASH_DRYRUN=1 bash ${FLASH} foo.img`, 'dryrun', false],
      [`env FLASH_DRYRUN=1 bash ${FLASH} foo.img --reload-mode uia`, 'dryrun', false],
      [`export FLASH_DRYRUN=1; bash ${FLASH} foo.img`, 'dryrun', false],
    ];
    for (const [command, mode, restartCapable] of modes) {
      const invocations = analyzeFlashAutoCommands(command);
      expect(invocations, command).toHaveLength(1);
      expect(invocations[0].mode, command).toBe(mode);
      expect(invocations[0].restartCapable, command).toBe(restartCapable);
    }
    // Default mode carries the image argument (and no synthetic --reload-mode).
    expect(analyzeFlashAutoCommands(`bash ${FLASH} foo.img`)[0]).toMatchObject({
      script: FLASH,
      args: ['foo.img'],
    });
  });

  it('resolves wrappers: cd &&, env/VAR prefixes, quotes, bash -lc, PowerShell, cmd /c, WSL and variables', () => {
    const cases = [
      `cd /root/work/d21x && bash ${FLASH} foo.img`,
      `cd /root/work/d21x && bash "./${FLASH}" "foo.img" --reload-mode ini`,
      `FOO=1 BAR="x y" bash ${FLASH} foo.img`,
      `env FOO=1 bash ${FLASH} foo.img`,
      `env -u FOO bash ${FLASH} foo.img`,
      `bash -lc "cd /root/work/d21x && bash ${FLASH} foo.img"`,
      `bash -lc 'cd /root/work/d21x && bash ${FLASH} foo.img'`,
      `bash -o pipefail -c "bash ${FLASH} foo.img"`,
      `sudo -u root bash ${FLASH} foo.img`,
      `timeout 900 bash ${FLASH} foo.img`,
      `nohup bash ${FLASH} foo.img >/tmp/flash.log 2>&1 &`,
      `S=${FLASH}; bash "$S" foo.img`,
      `R=ini; bash ${FLASH} foo.img --reload-mode "$R"`,
      `powershell.exe -NoProfile -Command "bash -lc 'cd /root/work/d21x && bash ${FLASH} foo.img'"`,
      `pwsh -Command "cd /root/work/d21x; bash ${FLASH} foo.img"`,
      `cmd /c "bash ${FLASH} foo.img"`,
      `wsl.exe -d Ubuntu-24.04 -u root -- bash -lc "cd /root/work/d21x && bash ${FLASH} foo.img"`,
      `wsl.exe -d Ubuntu-24.04 bash ${FLASH} foo.img`,
      `wsl.exe -e bash ${FLASH} foo.img`,
      `python3 -c "print(1)"; ./${FLASH} foo.img`,
    ];
    for (const command of cases) {
      const invocations = analyzeFlashAutoCommands(command);
      expect(invocations, command).toHaveLength(1);
      expect(invocations[0].restartCapable, command).toBe(true);
      expect(invocations[0].mode, command).toBe('ini');
    }
  });

  it('keeps FLASH_DRYRUN/skip-reload recognized through wrappers and quotes', () => {
    expect(analyzeFlashAutoCommands(`bash -lc "FLASH_DRYRUN=1 bash ${FLASH} foo.img"`)[0]?.mode).toBe('dryrun');
    expect(analyzeFlashAutoCommands(`env FLASH_DRYRUN=1 bash -lc "bash ${FLASH} foo.img --reload-mode uia"`)[0]?.mode).toBe('dryrun');
    expect(analyzeFlashAutoCommands(`bash -lc "cd /root/work/d21x && bash ${FLASH} foo.img --skip-reload"`)[0]?.mode).toBe('skip-reload');
    expect(analyzeFlashAutoCommands(`bash -lc "cd /root/work/d21x && bash ${FLASH} foo.img --reload-mode uia"`)[0]?.mode).toBe('uia');
    expect(analyzeFlashAutoCommands(`bash ${FLASH} foo.img --reload-mode uia --skip-reload`)[0]?.restartCapable).toBe(false);
    expect(analyzeFlashAutoCommands(`bash -lc "bash ${FLASH} --check"`)[0]?.mode).toBe('check');
    expect(analyzeFlashAutoCommands(`M=uia; bash ${FLASH} foo.img --reload-mode "$M"`)[0]?.mode).toBe('uia');
    expect(analyzeFlashAutoCommands(`FLASH_DRYRUN=1 bash ${FLASH} foo.img`)[0]?.mode).toBe('dryrun');
  });

  it('detects direct AiBurn restarts across PowerShell / CMD / bash wrappers', () => {
    const cases = [
      'powershell.exe -File restart_aiburn.ps1',
      'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\\Users\\Public\\restart_aiburn.ps1"',
      'powershell.exe -Command "Stop-Process -Name AiBurn -Force"',
      'Stop-Process -Name AiBurn -Force',
      'taskkill /F /IM AiBurn.exe',
      'bash -lc "powershell.exe -File restart_aiburn.ps1"',
      'wsl.exe -d Ubuntu-24.04 -- powershell.exe -File restart_aiburn.ps1',
      'cmd /c "taskkill /F /IM AiBurn.exe"',
    ];
    for (const command of cases) {
      const analysis = analyzeAiBurnRestartCommands(command);
      expect(analysis.directRestartCount, command).toBe(1);
      expect(analysis.restartCount, command).toBe(1);
      expect(analysis.flashInvocations, command).toEqual([]);
    }
  });

  it('ignores echo/grep/cat/heredoc/comment/read-only examples and other non-executable mentions', () => {
    const ignored = [
      `echo "bash ${FLASH} foo.img"`,
      `echo bash ${FLASH} foo.img`,
      `printf '%s\\n' "bash ${FLASH} foo.img"`,
      `grep -n "d211-flash-auto.sh" notes.txt`,
      `grep -n "bash ${FLASH} foo.img" notes.txt`,
      `cat notes.txt`,
      `# bash ${FLASH} foo.img`,
      `cat <<'EOF'\nbash ${FLASH} foo.img\nStop-Process -Name AiBurn -Force\nEOF`,
      `cat <<EOF\nbash ${FLASH} foo.img\nEOF`,
      `echo "powershell.exe -File restart_aiburn.ps1"`,
      `grep -n "Stop-Process -Name AiBurn" notes.txt`,
      `cat <<'EOF'\npowershell.exe -File restart_aiburn.ps1\ntaskkill /F /IM AiBurn.exe\nEOF`,
      `git log --grep "d211-flash-auto.sh"`,
      `echo "bash ${FLASH} foo.img" # bash ${FLASH} bar.img`,
      'command -v restart_aiburn.ps1',
      'which restart_aiburn.ps1',
      'Get-Content restart_aiburn.ps1',
      'powershell.exe -Command "Get-Content restart_aiburn.ps1"',
      'powershell.exe -Command "echo Stop-Process -Name AiBurn -Force"',
      'bash -c "echo Stop-Process -Name AiBurn -Force"',
    ];
    for (const command of ignored) {
      const analysis = analyzeAiBurnRestartCommands(command);
      expect(analysis.restartCount, command).toBe(0);
      expect(analysis.directRestartCount, command).toBe(0);
      expect(analysis.flashInvocations, command).toEqual([]);
    }
  });
});

describe('guardAiBurnRestartCommand — shared 10-minute AiBurn restart budget', () => {
  it('allows the first default ini restart, then blocks a second within 10 minutes with the precise Chinese protocol', () => {
    const s = 'sess-budget-ini';
    expect(guard(s, `bash ${FLASH} foo.img`, 1_000).blocked).toBe(false);

    const second = guard(s, `bash ${FLASH} foo.img`, 2_000);
    expect(second.blocked).toBe(true);
    expect(second.code).toBe('DRVPORT_AIBURN_RESTART_SPAM');
    expect(second.reason).toContain('600s');
    expect(second.reason).toContain('未等到设备');
    expect(second.reason).toContain('严禁');
    expect(second.reason).toContain('--skip-reload');
    expect(second.reason).toContain('aiburn.mjs --check');
    expect(second.reason).toContain('--recover --start');
    expect(second.reason).toContain('--reload-mode uia');
    expect(second.reason).toContain('serialhub');
    expect(second.reason).toContain('DEVECO_ALLOW_AIBURN_RESTART=1');
    expect(second.reason).not.toContain('冷却期 300s');

    // Blocked attempts do not refresh/extend the budget: 10 minutes after the allowed restart, one more is allowed.
    expect(guard(s, `bash ${FLASH} foo.img`, 1_000 + 10 * 60 * 1000 - 1).blocked).toBe(true);
    expect(guard(s, `bash ${FLASH} foo.img`, 1_000 + 10 * 60 * 1000).blocked).toBe(false);
    expect(guard(s, `bash ${FLASH} foo.img`, 1_000 + 10 * 60 * 1000 + 1).blocked).toBe(true);
  });

  it('always allows --skip-reload (repeatedly, and after a restart consumed the budget) without consuming budget', () => {
    const s = 'sess-skip-reload';
    for (let i = 0; i < 4; i += 1) {
      expect(guard(s, `bash ${FLASH} foo.img --skip-reload`, 1_000 + i * 1_000).blocked).toBe(false);
    }
    // --skip-reload did not consume the budget: the first real ini restart is still allowed.
    expect(guard(s, `cd /root/work/d21x && bash ${FLASH} foo.img`, 10_000).blocked).toBe(false);
    // During cooldown, --skip-reload stays allowed while default ini is blocked.
    expect(guard(s, `bash ${FLASH} foo.img --skip-reload`, 11_000).blocked).toBe(false);
    expect(guard(s, `bash ${FLASH} bar.img`, 12_000).blocked).toBe(true);
  });

  it('counts --reload-mode uia as restart-capable (may fall back to ini restart)', () => {
    const s = 'sess-uia';
    expect(guard(s, `bash ${FLASH} foo.img --reload-mode uia`, 1_000).blocked).toBe(false);
    expect(guard(s, `bash ${FLASH} bar.img --reload-mode uia`, 2_000).blocked).toBe(true);
    expect(guard(s, `bash ${FLASH} bar.img --reload-mode ini`, 3_000).blocked).toBe(true);
    expect(guard(s, `bash ${FLASH} bar.img --reload-mode=uia`, 4_000).blocked).toBe(true);
  });

  it('shares one budget between direct restarts and flash restarts in both directions', () => {
    const a = 'sess-shared-a';
    expect(guard(a, 'powershell.exe -File restart_aiburn.ps1', 1_000).blocked).toBe(false);
    const flashAfterDirect = guard(a, `bash ${FLASH} foo.img`, 5_000);
    expect(flashAfterDirect.blocked).toBe(true);
    expect(flashAfterDirect.code).toBe('DRVPORT_AIBURN_RESTART_SPAM');
    expect(guard(a, `bash ${FLASH} foo.img --skip-reload`, 6_000).blocked).toBe(false);

    const b = 'sess-shared-b';
    expect(guard(b, `bash ${FLASH} foo.img`, 1_000).blocked).toBe(false);
    expect(guard(b, 'Stop-Process -Name AiBurn -Force', 5_000).blocked).toBe(true);
    expect(guard(b, 'taskkill /F /IM AiBurn.exe', 6_000).blocked).toBe(true);
    expect(guard(b, 'powershell.exe -Command "Stop-Process -Name AiBurn -Force"', 7_000).blocked).toBe(true);
  });

  it('ignores --check/--set/--help/FLASH_DRYRUN=1 (no block, no budget consumption)', () => {
    const s = 'sess-ignored';
    for (const command of [
      `bash ${FLASH} --check`,
      `bash ${FLASH} --check --no-serial`,
      `bash ${FLASH} --set SERIAL_COM=COM5`,
      `bash ${FLASH} --help`,
      `bash ${FLASH} -h`,
      `FLASH_DRYRUN=1 bash ${FLASH} foo.img`,
      `env FLASH_DRYRUN=1 bash ${FLASH} foo.img --reload-mode uia`,
      `export FLASH_DRYRUN=1; bash ${FLASH} foo.img`,
      `bash -lc "FLASH_DRYRUN=1 bash ${FLASH} foo.img"`,
    ]) {
      expect(guard(s, command, 1_000).blocked, command).toBe(false);
    }
    // None of the ignored modes consumed the budget: the first real ini restart is still allowed.
    expect(guard(s, `bash ${FLASH} foo.img`, 2_000).blocked).toBe(false);
    expect(guard(s, `bash ${FLASH} foo.img`, 3_000).blocked).toBe(true);
    // Ignored modes remain allowed during the cooldown.
    expect(guard(s, `bash ${FLASH} --check`, 4_000).blocked).toBe(false);
    expect(guard(s, `bash ${FLASH} --set SERIAL_COM=COM5`, 5_000).blocked).toBe(false);
    expect(guard(s, `FLASH_DRYRUN=1 bash ${FLASH} foo.img`, 6_000).blocked).toBe(false);
  });

  it('blocks a single fresh command that would restart AiBurn more than once, without consuming the budget', () => {
    const s = 'sess-compound';
    const verdict = guard(s, `bash ${FLASH} a.img && powershell.exe -File restart_aiburn.ps1`, 1_000);
    expect(verdict.blocked).toBe(true);
    expect(verdict.code).toBe('DRVPORT_AIBURN_RESTART_SPAM');
    expect(verdict.reason).toContain('多次');
    // A blocked compound command did not consume the budget: one real restart is still allowed afterwards.
    expect(guard(s, `bash ${FLASH} b.img`, 2_000).blocked).toBe(false);
    expect(guard(s, `bash ${FLASH} c.img`, 3_000).blocked).toBe(true);
  });

  it('keeps direct restart loop protection and honors a real DEVECO_ALLOW_AIBURN_RESTART=1 override', () => {
    const s = 'sess-direct';
    expect(guard(s, 'powershell.exe -File restart_aiburn.ps1', 1_000).blocked).toBe(false);
    expect(guard(s, 'powershell.exe -Command "Stop-Process -Name AiBurn -Force"', 30_000).blocked).toBe(true);
    expect(guard(s, 'taskkill /F /IM AiBurn.exe', 40_000).blocked).toBe(true);
    expect(guard(s, 'DEVECO_ALLOW_AIBURN_RESTART=1 powershell.exe -File restart_aiburn.ps1', 50_000).blocked).toBe(false);
    expect(guard(s, 'env DEVECO_ALLOW_AIBURN_RESTART=1 Stop-Process -Name AiBurn -Force', 55_000).blocked).toBe(false);
    expect(guard(s, 'Stop-Process -Name AiBurn -Force', 60_000).blocked).toBe(true);
    expect(guard(s, 'Stop-Process -Name AiBurn -Force', 1_000 + 10 * 60 * 1000).blocked).toBe(false);
  });

  it('does not accept DEVECO_ALLOW_AIBURN_RESTART=1 written in comments/echo as an override', () => {
    const s = 'sess-override-comment';
    expect(guard(s, `bash ${FLASH} a.img`, 1_000).blocked).toBe(false);
    expect(guard(s, `bash ${FLASH} b.img # DEVECO_ALLOW_AIBURN_RESTART=1`, 2_000).blocked).toBe(true);
    expect(guard(s, `echo DEVECO_ALLOW_AIBURN_RESTART=1; bash ${FLASH} c.img`, 3_000).blocked).toBe(true);
    expect(guard(s, `cat <<'EOF'\nDEVECO_ALLOW_AIBURN_RESTART=1\nEOF\nbash ${FLASH} d.img`, 4_000).blocked).toBe(true);
    // A real prefix assignment / env prefix overrides the budget.
    expect(guard(s, `DEVECO_ALLOW_AIBURN_RESTART=1 bash ${FLASH} e.img`, 5_000).blocked).toBe(false);
    expect(guard(s, `env DEVECO_ALLOW_AIBURN_RESTART=1 bash ${FLASH} f.img`, 6_000).blocked).toBe(false);
    // Override commands are exempt (not budget resets): default ini is still blocked from the first real restart.
    expect(guard(s, `bash ${FLASH} g.img`, 7_000).blocked).toBe(true);
  });

  it('tracks the budget per session and uses a shared __global__ bucket when no session is given', () => {
    expect(guard('sess-A', `bash ${FLASH} foo.img`, 1_000).blocked).toBe(false);
    expect(guard('sess-B', `bash ${FLASH} foo.img`, 1_000).blocked).toBe(false);
    expect(guard('sess-A', `bash ${FLASH} foo.img`, 2_000).blocked).toBe(true);
    expect(guard('sess-B', `bash ${FLASH} foo.img`, 2_000).blocked).toBe(true);

    expect(guardAiBurnRestartCommand(null, 'oh_wsl_exec', { command: `bash ${FLASH} foo.img` }, 1_000).blocked).toBe(false);
    expect(guardAiBurnRestartCommand(undefined, 'oh_wsl_exec', { command: `bash ${FLASH} foo.img` }, 2_000).blocked).toBe(true);
  });

  it('is inert for non-shell tools, non-restart commands, and never blocks read-only inspection', () => {
    expect(guardAiBurnRestartCommand('sess-x', 'oh_wsl_fs', { command: `bash ${FLASH} foo.img` }, 1_000).blocked).toBe(false);
    expect(guard('sess-x', 'cd /root/work/d21x && ls', 1_000).blocked).toBe(false);
    expect(guard('sess-x', 'echo hi', 1_000).blocked).toBe(false);
    expect(guard('sess-x', `echo "bash ${FLASH} foo.img"`, 1_000).blocked).toBe(false);
    expect(guard('sess-x', `bash ${FLASH} --check`, 1_000).blocked).toBe(false);
    // A real restart after read-only checks is still the first allowed one.
    expect(guard('sess-x', `bash ${FLASH} foo.img`, 2_000).blocked).toBe(false);
  });
});

describe('buildAiBurnRecoveryHint — post-exit-2 / 未等到设备 recovery guidance', () => {
  it('returns a deterministic hint with exact helper commands for real flash exit 2 or device-missing output', () => {
    const hint = buildAiBurnRecoveryHint({ command: FLASH_CMD, exitCode: 2, stdout: '等待设备进升级模式并连接（最长 60s）' });
    expect(hint).toBeTruthy();
    expect(hint).toContain('AIB=$(ls -t logs/hm2b/*/driver-batch/aiburn.mjs | head -1); node "$AIB" --check');
    expect(hint).toContain('node "$AIB" --recover --start');
    expect(hint).toContain('node "$AIB" --start-burn');
    expect(hint).toContain('node "$AIB" --reenter-brom');
    expect(hint).toContain('--skip-reload');
    expect(hint).toContain('--reload-mode uia');
    expect(hint).toContain('serialhub');
    expect(hint).toContain('DEVECO_ALLOW_AIBURN_RESTART=1');
    expect(hint).toContain('严禁');
    expect(hint).toContain('iBOOT');
    expect(hint).toContain('Get-ChildItem logs/hm2b/*/driver-batch/aiburn.mjs');
    // Deterministic output for identical input.
    expect(buildAiBurnRecoveryHint({ command: FLASH_CMD, exitCode: 2, stdout: '等待设备进升级模式并连接（最长 60s）' })).toBe(hint);

    // Output-based triggers even when the exit code is not 2.
    expect(buildAiBurnRecoveryHint({ command: FLASH_CMD, exitCode: 1, stdout: 'ERROR: 未等到设备' })).toContain('AiBurn 恢复提示');
    expect(buildAiBurnRecoveryHint({ command: FLASH_CMD, exitCode: 0, stderr: 'No device available' })).toContain('AiBurn 恢复提示');
    expect(buildAiBurnRecoveryHint({ command: FLASH_CMD, exitCode: 3, stdout: 'The status of device: false; No device available' })).toContain('AiBurn 恢复提示');
    // --skip-reload / --reload-mode uia failures still get the hint (never rerun default ini).
    expect(buildAiBurnRecoveryHint({ command: `${FLASH_CMD} --skip-reload`, exitCode: 2 })).toContain('AiBurn 恢复提示');
    expect(buildAiBurnRecoveryHint({ command: `${FLASH_CMD} --reload-mode uia`, exitCode: 2 })).toContain('AiBurn 恢复提示');
  });

  it('recognizes the real flash execution through cd / bash -lc / PowerShell wrappers', () => {
    expect(buildAiBurnRecoveryHint({ command: `cd /root/work/d21x && bash ${FLASH} foo.img`, exitCode: 2 })).toContain('AiBurn 恢复提示');
    expect(buildAiBurnRecoveryHint({ command: `bash -lc "cd /root/work/d21x && bash ${FLASH} foo.img"`, exitCode: 2 })).toContain('AiBurn 恢复提示');
    expect(
      buildAiBurnRecoveryHint({
        command: `powershell.exe -NoProfile -Command "bash -lc 'cd /root/work/d21x && bash ${FLASH} foo.img'"`,
        exitCode: 2,
      }),
    ).toContain('AiBurn 恢复提示');
    expect(
      buildAiBurnRecoveryHint({
        command: `wsl.exe -d Ubuntu-24.04 -- bash -lc "cd /root/work/d21x && bash ${FLASH} foo.img"`,
        exitCode: 2,
      }),
    ).toContain('AiBurn 恢复提示');
  });

  it('returns null for successful runs, ignored modes, echo/grep/heredoc examples and non-flash commands', () => {
    expect(buildAiBurnRecoveryHint({ command: FLASH_CMD, exitCode: 0, stdout: 'Burn online successfully!' })).toBeNull();
    expect(buildAiBurnRecoveryHint({ command: `${FLASH_CMD} --skip-reload`, exitCode: 0, stdout: 'ok' })).toBeNull();
    expect(buildAiBurnRecoveryHint({ command: FLASH_CMD, exitCode: 1, stdout: 'ERROR: 镜像不存在' })).toBeNull();
    // Ignored modes never produce a recovery hint even if the output mentions the device.
    expect(buildAiBurnRecoveryHint({ command: `bash ${FLASH} --check`, exitCode: 2, stdout: '未等到设备' })).toBeNull();
    expect(buildAiBurnRecoveryHint({ command: `bash ${FLASH} --set SERIAL_COM=COM5`, exitCode: 2, stdout: '未等到设备' })).toBeNull();
    expect(buildAiBurnRecoveryHint({ command: `bash ${FLASH} --help`, exitCode: 2, stdout: 'No device available' })).toBeNull();
    expect(buildAiBurnRecoveryHint({ command: `FLASH_DRYRUN=1 bash ${FLASH} foo.img`, exitCode: 2, stdout: '未等到设备' })).toBeNull();
    // Echo / grep / heredoc examples are never real executions.
    expect(buildAiBurnRecoveryHint({ command: `echo "bash ${FLASH} foo.img"`, exitCode: 2, stdout: '未等到设备' })).toBeNull();
    expect(buildAiBurnRecoveryHint({ command: `grep -n "d211-flash-auto.sh" notes.txt`, exitCode: 2, stdout: 'No device available' })).toBeNull();
    expect(
      buildAiBurnRecoveryHint({
        command: `cat <<'EOF'\nbash ${FLASH} foo.img\nEOF`,
        exitCode: 2,
        stdout: '未等到设备',
      }),
    ).toBeNull();
    // Non-flash exit 2 or output mentioning the device.
    expect(buildAiBurnRecoveryHint({ command: 'scons -j16', exitCode: 2, stdout: 'No device available' })).toBeNull();
    expect(buildAiBurnRecoveryHint({ command: 'powershell.exe -File restart_aiburn.ps1', exitCode: 2, stdout: '未等到设备' })).toBeNull();
    expect(buildAiBurnRecoveryHint({ command: '', exitCode: 2, stdout: '未等到设备' })).toBeNull();
  });
});
