/**
 * Native WSL bridge tools for DeepSeek Harness:
 * - `oh_wsl_exec`: Run commands inside the bound WSL distro & Linux workdir
 * - `oh_wsl_fs`:   Read, write, edit, list, glob, and grep files inside WSL
 * - `oh_wsl_env`:  Inspect/switch WSL distro bindings and probe Linux build/hm2b readiness
 */
import path from 'node:path';
import { drvportParallelManager, formatParallelTimeout, RECOMMENDED_PARALLEL_STEPS } from '../drvport/parallel.js';
import { WORKER_PATH_GUARD_SCRIPT } from '../drvport/parallel-policy.js';
import { parseJsonLine } from '../drvport/status.js';
import { COVERAGE_HINTS } from '../drvport/coverage.js';
import { runDriverBatch } from '../drvport/driver-batch.js';
import {
  AIBURN_BURN_SAFE_PROTOCOL,
  analyzeFlashAutoCommands,
  detectDriverBatchCommand,
  extractCommandCdDir,
} from '../drvport/anti-fraud.js';
import { toContent, type V2ToolContext } from '../tools/shared/result.js';
import {
  execArgvInTarget,
  execBashInTarget,
  installDrvportPackInTarget,
  probeWslEnvironment,
  shellQuotePosix,
} from './bridge.js';
import {
  clearWslBinding,
  listWslDistrosAsync,
  resolveDrvportTarget,
  saveWslBinding,
  toWslUncPath,
} from './target.js';

interface WslExecArgs {
  command: string;
  cwd?: string;
  distro?: string;
  timeout_sec?: number;
}

function extractNextHm2bStepId(command: string, stdout: string): string | null {
  const trigger = detectDriverBatchCommand(command);
  if (!trigger || trigger.kind !== 'hm2b' || !['run', 'submit', 'resume'].includes(trigger.action)) {
    return null;
  }

  let nextStepId: string | null = null;
  // 1. Try JSON envelope lines from real hm2b 0.3.0 run / submit / resume (`--json`):
  //    `step.id`, `data.current_step_id`, `data.next_step.id`, `data.next.id`, `data.run.current_step_id`
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const obj = JSON.parse(trimmed) as {
        step?: { id?: unknown } | null;
        next?: { id?: unknown } | null;
        data?: {
          current_step_id?: unknown;
          next_step?: { id?: unknown } | null;
          next?: { id?: unknown } | null;
          step?: { id?: unknown } | null;
          run?: { current_step_id?: unknown } | null;
        };
        current_step_id?: unknown;
      };
      const cand =
        obj?.step?.id ??
        obj?.data?.next_step?.id ??
        obj?.data?.current_step_id ??
        obj?.data?.next?.id ??
        obj?.data?.step?.id ??
        obj?.data?.run?.current_step_id ??
        obj?.next?.id ??
        obj?.current_step_id;
      if (typeof cand === 'string' && cand.trim()) {
        nextStepId = cand.trim();
        break;
      }
    } catch {
      // ignore non-JSON line
    }
  }

  // 2. Fallback: parse plain runner text (`run/<id> running step/<step>`, `hm2b.js submit --step <id>`, `next_step: <id>`)
  if (!nextStepId) {
    const m =
      /(?:\brunning\s+step\/|hm2b\.js\s+submit\s+--step\s+|next[_\s-]*step\s*[:=]\s*)["']?([a-z0-9-]+)["']?/i.exec(
        stdout,
      );
    if (m) nextStepId = m[1].trim();
  }

  return nextStepId;
}

/**
 * Detect when an `oh_wsl_exec` invocation of `hm2b.js (run|submit|resume)` advances
 * into one of the 5 heavy multi-object parallel steps (`survey`, `osapi-scan`,
 * `osapi-map`, `driver-port`, `consume`). Note: `cases` and `integrate` are intentionally
 * serial-only (single-board exclusive / tightly coupled shared files).
 */
export function buildInlineParallelTriggerHint(
  command: string,
  stdout: string,
  sessionId?: string,
  workspaceDir?: string,
): string | null {
  const nextStepId = extractNextHm2bStepId(command, stdout);
  if (!nextStepId) return null;
  const settings = drvportParallelManager.getSettings(sessionId, workspaceDir);
  if (!settings.enabled) return null;

  const recMode = RECOMMENDED_PARALLEL_STEPS[nextStepId];
  if (!recMode) return null;

  return [
    `[DSH 可选并发加速提示 — 当前会话已显式开启并发模式，进入重负载步骤 \`${nextStepId}\`]`,
    `- 并发子代理已开启（当前上限 ${settings.maxConcurrency}，单分片超时 ${formatParallelTimeout(settings.timeoutSec)}）。`,
    `- 如需并行加速，可替代 \`tasks/migrate-driver-port.md\` 的单线程写法调用 \`oh_drvport_parallel\`（action="run", step_id="${nextStepId}", mode="${recMode}"）在当前批内拆片执行；复杂驱动或遇到异常时建议直接由主控串行完成。`,
    '- 负载均衡建议：体量特别大的重度驱动（如 `display`）建议单独划为独立分片，避免与大量其他驱动捆绑造成长尾拖慢。',
    recMode === 'scoped_write'
      ? '- **写域与波次后必验规约**：严格按 `C0 → C1 → C2 → C3` 批间顺序推进（同波次严禁跨批混派；`write_paths` 必须带 `.drvport/evidence/fetch.json` 实际 SDK 前缀）。**因分片无 Shell 权限，每波次返回后主控必须逐款补跑 `nm -u`、`hal-seq` 差异、`node .drvport/platforms/<platform>/tools/native-static-check.mjs` 与增量 `.o` 编译验证，全部通过再开下一批**；板测受限仍保留驱动并完成迁移，按台账仅隔离确认无法迁移的款，全部批次收束后再统一合入并提交一次 `hm2b submit`。'
      : '- 将目标驱动或模块均分给多个 `readonly` 分片并发分析，主控复核证据落盘后汇总产出并只提交一次 `hm2b submit`。',
  ].join('\n');
}

/**
 * Emit concise step-specific contract reminders when `hm2b` transitions into `burn`,
 * `cases`, `integrate`, or `closeout` so unattended overnight runs avoid known gate traps.
 */
export function buildInlineStepContractHint(command: string, stdout: string): string | null {
  const nextStepId = extractNextHm2bStepId(command, stdout);
  if (!nextStepId) return null;
  return [stepReminder(nextStepId), COVERAGE_HINTS[nextStepId]].filter(Boolean).join('\n') || null;
}

export interface AiBurnRecoveryHintInput {
  /** The exact shell command passed to `oh_wsl_exec` (parsed with the shared flash trigger analyzer). */
  command: string;
  exitCode: number;
  stdout?: string;
  stderr?: string;
}

/**
 * Build a deterministic recovery hint after a REAL `d211-flash-auto.sh` burn attempt
 * failed with exit 2 / `未等到设备` / `No device available`.
 *
 * Purely advisory: never runs recovery, never restarts anything. Echo/grep/heredoc
 * examples and `--check`/`--set`/`--help`/`FLASH_DRYRUN=1` runs produce no hint.
 */
export function buildAiBurnRecoveryHint(input: AiBurnRecoveryHintInput): string | null {
  const invocations = analyzeFlashAutoCommands(input.command ?? '');
  if (invocations.length === 0) return null;
  // Only actual burn attempts (ini/uia/skip-reload) can hit the post-reload "未等到设备" path.
  const isBurnAttempt = invocations.some(
    (inv) => inv.mode === 'ini' || inv.mode === 'uia' || inv.mode === 'skip-reload',
  );
  if (!isBurnAttempt) return null;
  const output = `${input.stdout ?? ''}\n${input.stderr ?? ''}`;
  const failed = input.exitCode === 2 || /未等到设备|No device available/i.test(output);
  if (!failed) return null;
  return [
    '[DSH AiBurn 恢复提示 — d211-flash-auto.sh 未等到设备]',
    '本次真实烧录以 exit 2 /「未等到设备」结束：这通常是 AiBurn 重启后的日志基线竞态，设备可能其实已连接。严禁重跑默认 `--reload-mode ini` 的 `d211-flash-auto.sh` 重试（每次都会强杀并重启 AiBurn，把已连接设备打断，最终只能人工 iBOOT+RESET）；也严禁 `Stop-Process` / `taskkill` / `restart_aiburn.ps1` 强杀 AiBurn。',
    '请按安全恢复协议处理（不会自动重跑烧录）：',
    '1) 只读诊断（WSL/bash，在项目根目录执行）：',
    '   AIB=$(ls -t logs/hm2b/*/driver-batch/aiburn.mjs | head -1); node "$AIB" --check',
    '   Windows PowerShell 等价：$AIB = (Get-ChildItem logs/hm2b/*/driver-batch/aiburn.mjs | Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName; node $AIB --check',
    '2) 按 `--check` 输出恢复：设备已连接/镜像已解析时用 `node "$AIB" --recover --start`（或 UIA 点「开始」/ `node "$AIB" --start-burn`）；需重新进 BROM 用 `node "$AIB" --recover` 或 `node "$AIB" --reenter-brom`；仍无法连接时按提示人工 iBOOT+RESET，不要反复重启 AiBurn。',
    '3) 镜像已加载时改用 `d211-flash-auto.sh <img...> --skip-reload`（已在 BROM 加 `--no-serial`），绝不重跑默认 ini；`--reload-mode uia` 仅当 AiBurn 历史列表已有同名条目时可用（失败仍会回退 ini 重启）。',
    '4) 烧录成功后必须重启 `serialhub`（`</dev/null >/dev/null 2>&1`）并用 `node "$AIB" --check` 确认串口/设备已恢复；确需再次重启 AiBurn 须经用户确认并前置 `DEVECO_ALLOW_AIBURN_RESTART=1`。',
  ].join('\n');
}

function stepReminder(nextStepId: string): string | null {
  if (nextStepId === 'driver-port') {
    return '[DSH 步骤契约提示 — `driver-port`] 默认按 `C0 → C1 → C2 → C3` 单代理逐款完成 `nm -u`、`hal-seq`、`native-static-check.mjs` 与增量 `.o` 编译验证再开下一款；全量按清单逐一完成源码、链接和 H-06 注册，匹配的 VE、WRI、SDMC、I2S 由执行器生成并重编。board_limited 只限制板测，保留并继续迁移该款。probe_repair 按对应计划修复后 --compile，勿调用全局 `hm2b pause`。';
  }
  if (nextStepId === 'build') {
    return '[DSH 步骤契约提示 — `build`] 全量迁移执行 node "$Q/main.mjs" --auto，按 $Q/build/relink.json 对新镜像预检并冻结本轮计划，禁止导入历史产物或日志。编译前务必核查**最新 `$SDK/.config`** 对照板级 `pinmux.c` 无引脚复用冲突（如 `GPAI0/PSADC0` 覆盖 `PA.0 UART0_TX`、`DVP/GMAC0/UART3/CAP0` 碰撞 `PE.0–PE.10`），并确认未加密 SPI-NAND 未开启 `CONFIG_AIC_SPIENC_QSPI0`。';
  }
  if (nextStepId === 'integrate') {
    return '[DSH 步骤契约提示 — `integrate`] 本步为串行独占步骤（禁止 `oh_drvport_parallel` scoped_write）：`integrate` 涉及紧密耦合的共享文件与 pm/i2s/display 最小任务集校验，请由主控串行完成，确保 H-06 `aic_native_dev.c` / `aic_native_init.c` 真实编入镜像并用 `nm` 核验强符号。';
  }
  if (nextStepId === 'consume') {
    return '[DSH 步骤契约提示 — `consume`] 必须完成全部上层消费面迁移并清零 `consumerForbid` 禁用符号；严禁只拿干净样本文件冒充完整消费面通过。';
  }
  if (nextStepId === 'cases') {
    return '[DSH 步骤契约提示 — `cases`] 本步为单板串口独占实测步骤（禁止 `oh_drvport_parallel` scoped_write，且不改源码）：执行前请确认 `bench-lock` TTL 充足并串行执行；务必区分**单边 native FAIL**（代码/注册/测试面差异，应修复重编重测）与**双边均受限/无硬件**（留痕记 `SKIP`），严禁占位 fixture；遇到持续输出不返回的 CLI（如 `cir` / `qep` / 原版 `test_i2s_loopback`）务必限时采集并执行 `reboot` 恢复 shell，切勿卡死串口。';
  }
  if (nextStepId === 'burn') {
    return `[DSH 无人值守烧录提示 — \`burn\`] 烧录前请先续期或重新申请较长 \`--ttl\` 的 \`bench-lock\`（如 1800s–3600s），并核查 \`output/<variant>/.config\` 与最新 \`$SDK/.config\` 对照 \`pinmux.c\` 无冲突且未盲开 \`SPIENC_QSPI0\`；无人值守且 \`flash-gate\` 通过时直接烧录，切勿因等待 \`burn_approval\` 停摆。${AIBURN_BURN_SAFE_PROTOCOL}`;
  }
  if (nextStepId === 'closeout') {
    return '[DSH 收尾门禁契约 — `closeout`] 若 `.drvport/native-final-state.json` 中存在任何合法 `verdict: "SKIP"` 驱动（如硬件缺失/厂商源码缺陷的 `env_limited_recorded` / `no_cli_face`）：**严禁**在 `.drvport/evidence/closeout.json` 中设置 `facts.final: true`（须省略或设 `false`，并提供非空 `facts.trim_note` 或 `trim_switch`），同时确保 `verification_plan.mode` 在 `build`/`cases`/`closeout` 间一致为 `"batch"`。仅 38 款全 PASS 零 SKIP 时才设 `facts.final: true`。';
  }
  return null;
}

export function createWslExecTool(location: string) {
  return {
    name: 'oh_wsl_exec',
    description:
      '在当前会话绑定的 WSL 发行版和 Linux 工作目录内执行 shell 命令（用于 drvport 23 步流水线的源码拉取、交叉编译、node .hm2b/bin/hm2b.js 命令与 21 道 Linux 门禁）。在 Linux/WSL 原生宿主下自动在本地执行。注意：启动后台常驻进程（如 serialhub / uart_web.py）时必须重定向 `</dev/null >/dev/null 2>&1`，避免等待管道 EOF 超时并杀死子进程。',
    input: {
      type: 'object' as const,
      properties: {
        command: {
          type: 'string',
          description: '要在 WSL bash -lc 中执行的命令',
        },
        cwd: {
          type: 'string',
          description: '可选 Linux 工作目录（绝对路径或相对于当前 WSL 工作目录）；省略时使用当前绑定的 WSL 工作目录',
        },
        distro: {
          type: 'string',
          description: '可选覆盖目标 WSL 发行版名称（如 Ubuntu-24.04）',
        },
        timeout_sec: {
          type: 'integer',
          description: '超时秒数，默认 600，上限 3600（全量 scons / git clone / d211-flash-auto.sh 建议显式传 900–1800）',
        },
      },
      required: ['command'],
      additionalProperties: false,
    },
    async execute(args: WslExecArgs, toolCtx?: V2ToolContext) {
      const target = resolveDrvportTarget(location, {
        distroOverride: args.distro,
      });
      const timeoutMs = Math.min(Math.max(args.timeout_sec ?? 600, 5), 3600) * 1000;
      const rawCwd = args.cwd?.trim();
      const effectiveCwd = rawCwd
        ? rawCwd.startsWith('/') || rawCwd === '~' || rawCwd.startsWith('~/')
          ? rawCwd
          : `${target.linuxWorkdir.replace(/\/+$/, '')}/${rawCwd.replace(/^\.?\//, '')}`
        : target.linuxWorkdir;

      const res = await execBashInTarget(target, args.command, {
        cwd: effectiveCwd,
        ensureDir: true,
        timeoutMs,
        signal: toolCtx?.signal,
      });

      const header =
        target.mode === 'wsl'
          ? `[WSL:${target.distro} ${effectiveCwd}] exit=${res.exitCode}`
          : `[LOCAL ${effectiveCwd}] exit=${res.exitCode}`;
      const parallelHint =
        res.exitCode === 0
          ? buildInlineParallelTriggerHint(args.command, res.stdout, toolCtx?.sessionID, target.hostWorkspaceDir)
          : null;
      const stepContractHint =
        res.exitCode === 0 ? buildInlineStepContractHint(args.command, res.stdout) : null;
      // Advisory only: append a deterministic AiBurn recovery hint after a REAL flash run
      // that ended in exit 2 / 未等到设备 / No device available. Never auto-runs recovery.
      const recoveryHint = buildAiBurnRecoveryHint({
        command: args.command,
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
      });
      // Only a real runner execution may start board work. `echo`/`grep`/heredoc
      // examples, `cd &&`/env/`bash -lc`/npx wrappers, and quoted or absolute paths
      // are resolved by the shared trigger parser. An explicit
      // `driver-batch/main.mjs --compile|--auto` invocation drives the loop itself,
      // so it must NOT be re-invoked here; its stdout (incl. [DSH_NEXT]) passes through.
      const trigger = detectDriverBatchCommand(args.command);
      const transition = trigger?.kind === 'hm2b';
      let batch: string | null = null;
      if (res.exitCode === 0 && transition) {
        // Respect an explicit `cd <project> &&` so the companion is staged in the
        // project the runner actually advanced, not only the bound workdir.
        let batchCwd = effectiveCwd;
        const cdDir = extractCommandCdDir(args.command);
        if (cdDir) {
          if (target.mode === 'wsl') {
            batchCwd = cdDir.startsWith('/')
              ? cdDir
              : `${effectiveCwd.replace(/\/+$/, '')}/${cdDir.replace(/^\.?\//, '')}`;
          } else {
            batchCwd = path.isAbsolute(cdDir) ? cdDir : path.resolve(effectiveCwd, cdDir);
          }
        }
        const batchTarget = target.mode === 'wsl'
          ? { ...target, linuxWorkdir: batchCwd, uncPath: toWslUncPath(target.distro, batchCwd) }
          : { ...target, linuxWorkdir: batchCwd };
        batch = await runDriverBatch(batchTarget, toolCtx?.sessionID, toolCtx?.signal);
      }
      const body = [res.stdout.trimEnd(), res.stderr.trimEnd(), parallelHint, stepContractHint, recoveryHint, batch]
        .filter(Boolean)
        .join('\n\n');

      return toContent({
        title: header,
        output: body ? `${header}\n\n${body}` : `${header}\n(无输出)`,
        metadata: {
          action: 'oh_wsl_exec',
          mode: target.mode,
          distro: target.mode === 'wsl' ? target.distro : null,
          cwd: effectiveCwd,
          exitCode: res.exitCode,
          timedOut: res.timedOut === true,
          stdout: res.stdout,
          stderr: res.stderr,
        },
      });
    },
  };
}

interface WslFsArgs {
  op: 'read' | 'write' | 'edit' | 'list' | 'glob' | 'grep';
  path?: string;
  file_path?: string;
  content?: string;
  old_string?: string;
  new_string?: string;
  replace_all?: boolean;
  offset?: number;
  limit?: number;
  pattern?: string;
  distro?: string;
}

const WSL_FS_HELPER_SCRIPT = `
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const req = JSON.parse(fs.readFileSync(0, 'utf8'));
const root = process.cwd();
${WORKER_PATH_GUARD_SCRIPT}
const rawPath = req.filePath || '.';
const relOrAbs = rawPath === '~'
  ? os.homedir()
  : rawPath.startsWith('~/')
    ? path.join(os.homedir(), rawPath.slice(2))
    : rawPath;
const fullPath = path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(root, relOrAbs);

function fail(msg) {
  process.stdout.write(JSON.stringify({ ok: false, error: msg }));
  process.exit(0);
}

function writeFileAtomic(targetPath, content) {
  let existingStat = null;
  try { existingStat = fs.lstatSync(targetPath); } catch {}
  if (existingStat && existingStat.isSymbolicLink()) {
    fs.writeFileSync(targetPath, content, 'utf8');
    return;
  }
  const tmpPath = path.join(
    path.dirname(targetPath),
    '.dsh-tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
  );
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    if (existingStat && existingStat.isFile()) {
      try { fs.chmodSync(tmpPath, existingStat.mode & 0o777); } catch {}
    }
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

try {
  if (req.scopedWrite) checkRelativeFile(rawPath);
  if (req.op === 'read') {
    if (!fs.existsSync(fullPath)) fail('File not found: ' + fullPath);
    const st = fs.statSync(fullPath);
    if (st.isDirectory()) fail('Path is a directory: ' + fullPath + ' (use op="list")');
    const offset = Math.max(1, Number(req.offset || 1));
    const limit = Math.min(2000, Math.max(1, Number(req.limit || 250)));
    const LARGE_FILE_BYTES = 4 * 1024 * 1024;
    const MAX_STREAM_SCAN_BYTES = 8 * 1024 * 1024;
    if (st.size > LARGE_FILE_BYTES) {
      // Stream bounded chunks so reading the head of a huge file (e.g. 43MB osapi-scan.json)
      // stays instant without loading tens of megabytes into memory.
      const { StringDecoder } = require('node:string_decoder');
      const decoder = new StringDecoder('utf8');
      const fd = fs.openSync(fullPath, 'r');
      const chunkSize = 64 * 1024;
      const buf = Buffer.allocUnsafe(chunkSize);
      const slice = [];
      let carry = '';
      let lineNo = 0;
      let bytesReadTotal = 0;
      let hitEof = false;
      try {
        while (bytesReadTotal < MAX_STREAM_SCAN_BYTES && slice.length < limit) {
          const n = fs.readSync(fd, buf, 0, chunkSize, bytesReadTotal);
          if (n <= 0) {
            hitEof = true;
            carry += decoder.end();
            break;
          }
          bytesReadTotal += n;
          const combined = carry + decoder.write(buf.subarray(0, n));
          const parts = combined.split(/\\r?\\n/);
          carry = parts.pop() || '';
          for (const part of parts) {
            lineNo += 1;
            if (lineNo >= offset && slice.length < limit) {
              slice.push(part);
            }
          }
        }
        if (hitEof && carry && slice.length < limit) {
          lineNo += 1;
          if (lineNo >= offset) slice.push(carry);
        }
      } finally {
        fs.closeSync(fd);
      }
      if (slice.length === 0 && !hitEof) {
        const mb = (st.size / (1024 * 1024)).toFixed(1);
        fail('File is ' + mb + ' MB; seeking to line ' + offset + ' exceeded the 8 MB read cap. Use op="grep" with a narrow pattern instead.');
      }
      const numbered = slice.map((line, i) => String(offset + i).padStart(5, ' ') + ' | ' + line).join('\\n');
      process.stdout.write(JSON.stringify({
        ok: true,
        path: fullPath,
        offset,
        totalLines: hitEof ? lineNo : undefined,
        sizeBytes: st.size,
        returnedLines: slice.length,
        truncatedScan: !hitEof,
        note: !hitEof ? '大文件已按流式窗口读取；如需检索特定驱动请改用 op="grep"。' : undefined,
        text: numbered,
      }));
    } else {
      const raw = fs.readFileSync(fullPath, 'utf8');
      const lines = raw.split(/\\r?\\n/);
      const slice = lines.slice(offset - 1, offset - 1 + limit);
      const numbered = slice.map((line, i) => String(offset + i).padStart(5, ' ') + ' | ' + line).join('\\n');
      process.stdout.write(JSON.stringify({
        ok: true,
        path: fullPath,
        offset,
        totalLines: lines.length,
        returnedLines: slice.length,
        text: numbered,
      }));
    }
  } else if (req.op === 'write') {
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileAtomic(fullPath, String(req.content ?? ''));
    process.stdout.write(JSON.stringify({ ok: true, path: fullPath, bytes: Buffer.byteLength(String(req.content ?? ''), 'utf8') }));
  } else if (req.op === 'edit') {
    if (!fs.existsSync(fullPath)) fail('File not found: ' + fullPath);
    const prev = fs.readFileSync(fullPath, 'utf8');
    const oldStr = String(req.oldString ?? '');
    const newStr = String(req.newString ?? '');
    if (!oldStr) fail('old_string is required');
    const count = prev.split(oldStr).length - 1;
    if (count === 0) {
      const normPrev = prev.replace(/\\r\\n/g, '\\n');
      const normOld = oldStr.replace(/\\r\\n/g, '\\n');
      if (normOld && normPrev.includes(normOld)) {
        fail('old_string line-ending mismatch (CRLF vs LF) in ' + fullPath + '; match the file line endings or read lines first');
      }
      fail('old_string not found in ' + fullPath);
    }
    if (count > 1 && !req.replaceAll) fail('old_string matched ' + count + ' times; set replace_all=true or provide more context');
    const next = req.replaceAll ? prev.split(oldStr).join(newStr) : prev.replace(oldStr, () => newStr);
    writeFileAtomic(fullPath, next);
    process.stdout.write(JSON.stringify({ ok: true, path: fullPath, replacements: req.replaceAll ? count : 1 }));
  } else if (req.op === 'list') {
    if (!fs.existsSync(fullPath)) fail('Directory not found: ' + fullPath);
    const entries = fs.readdirSync(fullPath, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 300)
      .map((e) => ({ name: e.name, type: e.isDirectory() ? 'dir' : e.isSymbolicLink() ? 'symlink' : 'file' }));
    process.stdout.write(JSON.stringify({ ok: true, path: fullPath, entries }));
  } else {
    fail('Unsupported op: ' + req.op);
  }
} catch (err) {
  fail(err && err.message ? err.message : String(err));
}
`;

export function createWslFsTool(location: string) {
  return {
    name: 'oh_wsl_fs',
    description:
      '在当前绑定的 WSL Linux 工作目录中执行文件操作（read/write/edit/list/glob/grep）。所有写入操作均自动受 drvport `tools/pre-execute` 保护，禁止写入 .hm2b/runs/**、.hm2b/latest.json 或 workflows/*.yaml。',
    input: {
      type: 'object' as const,
      properties: {
        op: {
          type: 'string',
          enum: ['read', 'write', 'edit', 'list', 'glob', 'grep'],
          description: '文件操作类型',
        },
        file_path: {
          type: 'string',
          description: '目标文件或目录路径（相对于 WSL 工作目录或 Linux 绝对路径）',
        },
        path: {
          type: 'string',
          description: 'file_path 的别名',
        },
        content: {
          type: 'string',
          description: 'op="write" 时写入的完整文件内容',
        },
        old_string: {
          type: 'string',
          description: 'op="edit" 时要替换的原文片段',
        },
        new_string: {
          type: 'string',
          description: 'op="edit" 时替换后的新文本',
        },
        replace_all: {
          type: 'boolean',
          description: 'op="edit" 时是否替换全部匹配项，默认 false',
        },
        offset: {
          type: 'integer',
          description: 'op="read" 起始行号（从 1 开始），默认 1',
        },
        limit: {
          type: 'integer',
          description: 'op="read" 最大行数，默认 250',
        },
        pattern: {
          type: 'string',
          description: 'op="glob" 时的文件名通配模式，或 op="grep" 时的搜索文本/正则',
        },
        distro: {
          type: 'string',
          description: '可选覆盖 WSL 发行版名称',
        },
      },
      required: ['op'],
      additionalProperties: false,
    },
    async execute(args: WslFsArgs, context?: V2ToolContext) {
      const access = drvportParallelManager.workerFileAccess(context?.sessionID, args);
      const target = access?.target ?? resolveDrvportTarget(location, { distroOverride: args.distro });
      const filePath = access?.relativePath ?? args.file_path ?? args.path ?? '.';

      // No shell interpolation for worker searches, including on native Windows (cmd.exe).
      if (access && (args.op === 'glob' || args.op === 'grep')) {
        const glob = args.op === 'glob';
        const pattern = args.pattern?.trim() || (glob ? '*' : '');
        if (!pattern) return toContent({ output: '请提供要搜索的 pattern。' });
        const argv = glob
          ? ['rg', '--files', '--max-depth', '6', '-g', pattern, '--', filePath]
          : ['rg', '-n', '--no-heading', '--max-count', '200', '--', pattern, filePath];
        const opts = { timeoutMs: 20_000, signal: context?.signal };
        let res = await execArgvInTarget(target, argv, opts);
        if (res.exitCode === 127 && target.mode === 'wsl') {
          const base = filePath.startsWith('/') ? filePath : `./${filePath}`;
          res = await execArgvInTarget(target, glob
            ? ['find', base, '-maxdepth', '6', '-name', pattern]
            : ['grep', '-rnE', '--', pattern, base], opts);
        }
        return toContent({
          output: res.stdout.trim().split(/\r?\n/).slice(0, 200).join('\n') || res.stderr.trim() || '(无匹配结果)',
          metadata: { action: 'oh_wsl_fs', op: args.op, exitCode: res.exitCode },
        });
      }

      if (args.op === 'glob') {
        const pat = args.pattern?.trim() || '*';
        const base = filePath === '.' ? '.' : filePath;
        const cmd = `find ${shellQuotePosix(base)} -maxdepth 6 \\( -name .git -o -name output -o -name images -o -name node_modules \\) -prune -o -name ${shellQuotePosix(pat)} -print | head -n 200; _rc=\${PIPESTATUS[0]}; [ "$_rc" = 141 ] && _rc=0; exit "$_rc"`;
        const res = await execBashInTarget(target, cmd, { ensureDir: true, timeoutMs: 30_000, signal: context?.signal });
        const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean);
        const errText = res.stderr.trim();
        if (lines.length === 0 && res.exitCode !== 0 && errText) {
          return toContent({
            title: `WSL glob "${pat}" 失败`,
            output: errText,
            metadata: { action: 'oh_wsl_fs', op: 'glob', ok: false, exitCode: res.exitCode, error: errText },
          });
        }
        return toContent({
          title: `WSL glob "${pat}" (${lines.length} 项)`,
          output: lines.length
            ? (res.exitCode !== 0 && errText ? `${lines.join('\n')}\n\n[stderr (exit=${res.exitCode})]\n${errText}` : lines.join('\n'))
            : '(无匹配文件)',
          metadata: { action: 'oh_wsl_fs', op: 'glob', count: lines.length, paths: lines, exitCode: res.exitCode },
        });
      }

      if (args.op === 'grep') {
        const pat = args.pattern?.trim();
        if (!pat) {
          return toContent({
            title: 'WSL grep 缺少 pattern',
            output: '请提供要搜索的 pattern。',
            metadata: { action: 'oh_wsl_fs', op: 'grep', ok: false },
          });
        }
        const base = filePath === '.' ? '.' : filePath;
        const cmd = `if command -v rg >/dev/null 2>&1; then rg -n --no-heading --max-count 200 --glob '!.git' --glob '!output' --glob '!images' --glob '!node_modules' -- ${shellQuotePosix(pat)} ${shellQuotePosix(base)} | head -n 300; _rc=\${PIPESTATUS[0]}; [ "$_rc" = 141 ] && _rc=0; exit "$_rc"; else grep -rnE --exclude-dir=.git --exclude-dir=output --exclude-dir=images --exclude-dir=node_modules -- ${shellQuotePosix(pat)} ${shellQuotePosix(base)} | head -n 300; _rc=\${PIPESTATUS[0]}; [ "$_rc" = 141 ] && _rc=0; exit "$_rc"; fi`;
        const res = await execBashInTarget(target, cmd, { ensureDir: true, timeoutMs: 45_000, signal: context?.signal });
        const outText = res.stdout.trim();
        const errText = res.stderr.trim();
        if (!outText && res.exitCode !== 0 && res.exitCode !== 1 && errText) {
          return toContent({
            title: `WSL grep "${pat}" 失败 (exit=${res.exitCode})`,
            output: errText,
            metadata: { action: 'oh_wsl_fs', op: 'grep', ok: false, exitCode: res.exitCode, error: errText },
          });
        }
        return toContent({
          title: `WSL grep "${pat}"`,
          output: outText
            ? (res.exitCode > 1 && errText ? `${outText}\n\n[stderr (exit=${res.exitCode})]\n${errText}` : outText)
            : '(无匹配结果)',
          metadata: { action: 'oh_wsl_fs', op: 'grep', exitCode: res.exitCode },
        });
      }

      const payload = JSON.stringify({
        op: args.op,
        filePath,
        scopedWrite: Boolean(access?.relativePath),
        content: args.content,
        oldString: args.old_string,
        newString: args.new_string,
        replaceAll: args.replace_all === true,
        offset: args.offset,
        limit: args.limit,
      });

      const res = await execArgvInTarget(target, ['node', '-e', WSL_FS_HELPER_SCRIPT], {
        ensureDir: !access,
        signal: context?.signal,
        input: payload,
        timeoutMs: 20_000,
      });

      const parsed = parseJsonLine(res.stdout);

      if (!parsed || parsed.ok !== true) {
        const errMsg =
          (typeof parsed?.error === 'string' && parsed.error) ||
          res.stderr.trim() ||
          res.stdout.trim() ||
          `WSL fs ${args.op} failed (exit=${res.exitCode})`;
        if (access && (args.op === 'write' || args.op === 'edit')) {
          drvportParallelManager.recordWorkerFileWriteFailure(
            context?.sessionID,
            args.op,
            access.relativePath ?? filePath,
            errMsg,
          );
        }
        return toContent({
          title: `WSL fs ${args.op} 失败`,
          output: errMsg,
          metadata: { action: 'oh_wsl_fs', op: args.op, ok: false, error: errMsg },
        });
      }

      if (args.op === 'read') {
        return toContent({
          title: `WSL read ${parsed.path} (${parsed.offset}-${Number(parsed.offset) + Number(parsed.returnedLines) - 1}/${parsed.totalLines})`,
          output: String(parsed.text ?? ''),
          metadata: { action: 'oh_wsl_fs', op: 'read', ...parsed },
        });
      }

      if (args.op === 'list') {
        const entries = (parsed.entries as Array<{ name: string; type: string }>) ?? [];
        const lines = entries.map((e) => `${e.type === 'dir' ? '[DIR] ' : e.type === 'symlink' ? '[LNK] ' : '      '}${e.name}`);
        return toContent({
          title: `WSL list ${parsed.path} (${entries.length} 项)`,
          output: lines.join('\n') || '(空目录)',
          metadata: { action: 'oh_wsl_fs', op: 'list', ...parsed },
        });
      }

      if (args.op === 'write') {
        if (access) {
          drvportParallelManager.recordWorkerFileWrite(context?.sessionID, 'write', access.relativePath ?? filePath);
        }
        return toContent({
          title: `WSL write ${parsed.path}`,
          output: `已写入 ${parsed.path}（${parsed.bytes} 字节）。`,
          metadata: { action: 'oh_wsl_fs', op: 'write', ...parsed },
        });
      }

      if (access) {
        drvportParallelManager.recordWorkerFileWrite(context?.sessionID, 'edit', access.relativePath ?? filePath);
      }
      return toContent({
        title: `WSL edit ${parsed.path}`,
        output: `已更新 ${parsed.path}（替换 ${parsed.replacements} 处）。`,
        metadata: { action: 'oh_wsl_fs', op: 'edit', ...parsed },
      });
    },
  };
}

interface WslEnvArgs {
  action?: 'status' | 'list_distros' | 'set_binding' | 'clear_binding' | 'check' | 'install_pack';
  distro?: string;
  linux_workdir?: string;
  force?: boolean;
  platform?: string;
}

export function createWslEnvTool(location: string) {
  return {
    name: 'oh_wsl_env',
    description:
      '管理与探测 Windows→WSL 桥接环境：查看当前绑定的 WSL 发行版/Linux 目录、列出本机所有 WSL 发行版、切换绑定、执行 WSL 工具链与 `hm2b platform check d21x` 自检，或向 WSL 安装 drvport 能力包。',
    input: {
      type: 'object' as const,
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'list_distros', 'set_binding', 'clear_binding', 'check', 'install_pack'],
          description: '操作类型，默认 status',
        },
        distro: {
          type: 'string',
          description: 'action="set_binding" 时指定的 WSL 发行版名称（如 Ubuntu-24.04）',
        },
        linux_workdir: {
          type: 'string',
          description: 'action="set_binding" 时指定的 WSL Linux 工作目录（支持 ~/... 或绝对路径）',
        },
        force: {
          type: 'boolean',
          description: 'action="install_pack" 时是否强制覆盖不同版本 engine',
        },
        platform: {
          type: 'string',
          description: 'action="check" 时要校验的平台名，默认 d21x',
        },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args: WslEnvArgs) {
      const action = args.action ?? 'status';

      if (action === 'list_distros') {
        const distros = await listWslDistrosAsync({ bypassCache: true });
        const lines = distros.length
          ? distros.map((d) => `- ${d.isDefault ? '* ' : '  '}${d.name} (${d.state}, WSL${d.version})`)
          : ['当前系统未检测到 WSL 发行版（或在非 Windows 环境运行）。'];
        return toContent({
          title: `WSL 发行版列表（${distros.length} 个）`,
          output: lines.join('\n'),
          metadata: { action: 'oh_wsl_env', subaction: 'list_distros', distros },
        });
      }

      if (action === 'set_binding') {
        const distro = args.distro?.trim();
        const linuxDir = args.linux_workdir?.trim();
        if (!distro || !linuxDir) {
          return toContent({
            title: '设置 WSL 绑定失败',
            output: '请同时提供 distro（如 Ubuntu-24.04）和 linux_workdir（如 ~/work/d21x）。',
            metadata: { action: 'oh_wsl_env', subaction: 'set_binding', ok: false },
          });
        }
        const saved = saveWslBinding(location, distro, linuxDir);
        return toContent({
          title: `已绑定 WSL: ${saved.distro}`,
          output: `已为当前工作区保存 WSL 绑定：\n- 发行版: ${saved.distro}\n- Linux 工作目录: ${saved.linuxWorkdir}`,
          metadata: { action: 'oh_wsl_env', subaction: 'set_binding', ok: true, binding: saved },
        });
      }

      if (action === 'clear_binding') {
        const cleared = clearWslBinding(location);
        return toContent({
          title: cleared ? '已清除 WSL 绑定' : '当前工作区无自定义 WSL 绑定',
          output: cleared ? '已清除当前工作区的自定义 WSL 绑定，恢复三级自动解析。' : '无需清除。',
          metadata: { action: 'oh_wsl_env', subaction: 'clear_binding', cleared },
        });
      }

      const target = resolveDrvportTarget(location);

      if (action === 'install_pack') {
        const res = await installDrvportPackInTarget(target, { force: args.force === true });
        return toContent({
          title: res.ok ? `已向 ${target.mode === 'wsl' ? `WSL:${target.distro}` : '本地'} 安装 drvport` : 'drvport 安装失败',
          output: res.ok
            ? `已校验并安装 ${res.bundle?.id}@${res.bundle?.version}（${res.files} 个文件）到 ${res.project}`
            : res.message ?? '安装失败',
          metadata: { action: 'oh_wsl_env', subaction: 'install_pack', target, result: res },
        });
      }

      if (action === 'check') {
        const report = await probeWslEnvironment(target, {
          runPlatformCheck: true,
          platform: args.platform ?? 'd21x',
        });
        const lines = [
          `目标环境：${target.mode === 'wsl' ? `WSL (${target.distro}) — ${target.linuxWorkdir}` : `本地 — ${target.linuxWorkdir}`}`,
          `- OS: ${report.os ?? '未知'} (${report.kernel ?? '-'})`,
          `- Node.js: ${report.node ?? '未安装'}`,
          `- Git: ${report.git ?? '未安装'}`,
          `- Python2: ${report.python2 ?? '未探测到'}`,
          `- Python3: ${report.python3 ?? '未探测到'}`,
          `- SCons: ${report.scons ?? '未探测到'}`,
          `- riscv64-unknown-elf-gcc: ${report.riscvGcc ?? '未在 PATH 中（构建阶段从 SDK 解压）'}`,
          `- drvport 能力包: ${report.drvportInstalled ? '已安装' : '未安装'}`,
        ];
        if (report.platformCheckD21x) {
          lines.push(
            `- platform check ${args.platform ?? 'd21x'}: ${report.platformCheckD21x.ok ? 'PASS' : `FAIL (exit=${report.platformCheckD21x.exitCode})`}`,
          );
        }
        if (report.error) {
          lines.push(`- 错误: ${report.error}`);
        }
        return toContent({
          title: `WSL 环境自检（${report.ok ? '就绪' : '需处理'}）`,
          output: lines.join('\n'),
          metadata: { action: 'oh_wsl_env', subaction: 'check', report },
        });
      }

      // action === 'status'
      const distros = await listWslDistrosAsync();
      const lines = [
        `当前执行模式：${target.mode === 'wsl' ? 'Windows → WSL 透明桥接' : '本地直接执行'}`,
        ...(target.mode === 'wsl'
          ? [
              `- WSL 发行版：${target.distro}（解析来源：${target.source}）`,
              `- Linux 工作目录：${target.linuxWorkdir}`,
              `- Windows UNC 路径：${target.uncPath}`,
            ]
          : [`- 工作目录：${target.linuxWorkdir}`]),
        ...(distros.length > 0 ? [`- 可用 WSL 发行版：${distros.map((d) => `${d.isDefault ? '*' : ''}${d.name}`).join(', ')}`] : []),
      ];
      return toContent({
        title: target.mode === 'wsl' ? `WSL 桥接：${target.distro}` : '本地模式',
        output: lines.join('\n'),
        metadata: { action: 'oh_wsl_env', subaction: 'status', target, distros },
      });
    },
  };
}
