/**
 * Zero-trust anti-fraud & pinmux safety guardrails for `hm2b submit`.
 *
 * Enforces hard code-level blocks in `tools/pre-execute` (without modifying any
 * of the 611 verbatim files in `assets/drvport/`) to prevent silent boot failures,
 * fabricated placeholder/fixture evidence, incomplete `consume` passes, and mass
 * `SKIP` closeouts from being rubber-stamped as `23/23 completed`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execArgvInTarget } from '../wsl/bridge.js';
import type { DrvportExecutionTarget } from '../wsl/target.js';
import { parseJsonLine } from './status.js';
import { blockerEvidenceCandidates } from './coverage.js';
import { validateSubmission, type SubmissionEvidence } from './submission.js';

export interface AntiFraudVerdict {
  blocked: boolean;
  code?: string;
  reason?: string;
}

const SHELL_SUBMIT_TOOL_RE = /^(?:oh_wsl_exec|bash|shell|exec|command|run_command|terminal|powershell|pwsh|sh|cmd|zsh)$/i;
const HM2B_SUBMIT_RE = /\bhm2b(?:\.js)?["']?\s+submit\b/i;
const STEP_FLAG_RE = /--step(?:=|\s+)["'`]?([a-z0-9_-]+)["'`]?/i;
const GUARDED_STEPS = new Set(['driver-port', 'build', 'burn', 'integrate', 'consume', 'cases', 'green-compare', 'closeout']);

const PLACEHOLDER_EVIDENCE_RE =
  /\b(?:provisional\s+gate\s+fixture|synthetic\s+placeholders?|placeholder\s+(?:logs?|results?|evidence|fixtures?)|gate\s+fixture|not\s+(?:a\s+)?valid\s+board\s+results?|no\s+board\s+a\/b\s+execution)\b|占位\s*(?:fixture|日志|数据|结果)|假\s*A\/B|不是真实板测|伪造(?:板测|日志|证据)/i;

const INCOMPLETE_CONSUME_RE =
  /\b[1-9]\d*\s+files?\s+still\s+contain\s+(?:forbid(?:den)?|rt)\b|full\s+consumer\s+migration\b[\s\S]{0,60}\bnot\s+performed\b|\bsample\s+only\b|未迁移完成/i;

const PINMUX_CONFLICT_RULES: ReadonlyArray<{
  uartKey: string;
  badKey: string;
  pin: string;
  detail: string;
}> = [
  {
    uartKey: 'CONFIG_AIC_USING_UART0',
    badKey: 'CONFIG_AIC_USING_GPAI0',
    pin: 'PA.0 (UART0_TX)',
    detail: 'd21x pinmux.c 中 GPAI0 会把 PA.0 从 UART0_TX (func=5) 覆盖为模拟 ADC (func=2)，导致重启后串口彻底静默 0 字节！',
  },
  {
    uartKey: 'CONFIG_AIC_USING_UART0',
    badKey: 'CONFIG_AIC_USING_GPAI1',
    pin: 'PA.1 (UART0_RX)',
    detail: 'd21x pinmux.c 中 GPAI1 会把 PA.1 从 UART0_RX (func=5) 覆盖为模拟 ADC (func=2)，导致串口无法接收输入！',
  },
  {
    uartKey: 'CONFIG_AIC_USING_UART0',
    badKey: 'CONFIG_AIC_USING_PSADC0',
    pin: 'PA.0 (UART0_TX)',
    detail: 'd21x pinmux.c 中 PSADC0 会把 PA.0 从 UART0_TX (func=5) 覆盖为 func=3，导致串口输出静默 0 字节！',
  },
  {
    uartKey: 'CONFIG_AIC_USING_UART0',
    badKey: 'CONFIG_AIC_USING_PSADC1',
    pin: 'PA.1 (UART0_RX)',
    detail: 'd21x pinmux.c 中 PSADC1 会把 PA.1 从 UART0_RX (func=5) 覆盖为 func=3，导致串口无法接收输入！',
  },
];

function isConfigEnabled(configText: string, key: string): boolean {
  const re = new RegExp(`^\\s*${key}=y\\b`, 'm');
  return re.test(configText);
}

/**
 * Strip C block/line comments while preserving newlines (for accurate line numbers)
 * and leaving string/character literals untouched.
 */
function stripCCommentsPreserveNewlines(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < n) {
        const c = source[i];
        out += c;
        i += 1;
        if (c === '\\' && i < n) {
          out += source[i];
          i += 1;
        } else if (c === quote) {
          break;
        }
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function evalPreprocessorExpr(
  expr: string,
  enabled: ReadonlySet<string>,
  intValues: ReadonlyMap<string, number> = new Map(),
): boolean {
  const tokens: string[] = [];
  const re = /\s*(defined|\|\||&&|==|!=|<=|>=|[<>!()\-]|0[xX][0-9A-Fa-f]+|[A-Za-z_][A-Za-z0-9_]*|[0-9]+)\s*/gy;
  let pos = 0;
  while (pos < expr.length) {
    re.lastIndex = pos;
    const m = re.exec(expr);
    if (!m) break;
    tokens.push(m[1]);
    pos = re.lastIndex;
  }
  let idx = 0;
  const peek = () => tokens[idx];
  const consume = () => tokens[idx++];

  const isDefined = (name: string): boolean => enabled.has(name) || intValues.has(name);
  const valueOf = (name: string): number => {
    const v = intValues.get(name);
    if (v !== undefined) return v;
    return enabled.has(name) ? 1 : 0;
  };

  const parseOr = (): number => {
    let val = parseAnd();
    while (peek() === '||') {
      consume();
      const rhs = parseAnd();
      val = val !== 0 || rhs !== 0 ? 1 : 0;
    }
    return val;
  };
  const parseAnd = (): number => {
    let val = parseEquality();
    while (peek() === '&&') {
      consume();
      const rhs = parseEquality();
      val = val !== 0 && rhs !== 0 ? 1 : 0;
    }
    return val;
  };
  const parseEquality = (): number => {
    let val = parseRelational();
    while (peek() === '==' || peek() === '!=') {
      const op = consume();
      const rhs = parseRelational();
      val = (op === '==' ? val === rhs : val !== rhs) ? 1 : 0;
    }
    return val;
  };
  const parseRelational = (): number => {
    let val = parseUnary();
    while (peek() === '<' || peek() === '<=' || peek() === '>' || peek() === '>=') {
      const op = consume();
      const rhs = parseUnary();
      if (op === '<') val = val < rhs ? 1 : 0;
      else if (op === '<=') val = val <= rhs ? 1 : 0;
      else if (op === '>') val = val > rhs ? 1 : 0;
      else val = val >= rhs ? 1 : 0;
    }
    return val;
  };
  const parseUnary = (): number => {
    if (peek() === '!') {
      consume();
      return parseUnary() === 0 ? 1 : 0;
    }
    if (peek() === '-') {
      consume();
      return -parseUnary();
    }
    return parsePrimary();
  };
  const parsePrimary = (): number => {
    const tok = consume();
    if (!tok) return 0;
    if (tok === '(') {
      const val = parseOr();
      if (peek() === ')') consume();
      return val;
    }
    if (tok === 'defined') {
      if (peek() === '(') {
        consume();
        const name = consume() ?? '';
        if (peek() === ')') consume();
        return isDefined(name) ? 1 : 0;
      }
      const name = consume() ?? '';
      return isDefined(name) ? 1 : 0;
    }
    if (/^0[xX][0-9A-Fa-f]+$/.test(tok)) {
      return Number.parseInt(tok, 16);
    }
    if (/^[0-9]+$/.test(tok)) {
      return Number.parseInt(tok, 10);
    }
    return valueOf(tok);
  };

  return parseOr() !== 0;
}

export interface PinmuxConflict {
  pin: string;
  claims: Array<{ line: number; func: string; owner: string }>;
}

/**
 * Dynamically parse a board `pinmux.c` against an active `.config` to catch EVERY
 * multi-owner pin collision across enabled `#ifdef` / `#ifndef` / `#if` / `#elif` / `#else`
 * blocks (e.g. `PA.0` UART0 vs GPAI0, `PE.10` UART3 vs DVP, `PE.6` GMAC0 vs CAP0).
 *
 * Unconditional board-default fallback entries (`owner === ''`) are ignored so boards
 * that list default GPIO fallbacks at the end of `aic_pinmux_config[]` do not false-positive.
 */
export function parsePinmuxConflicts(pinmuxText: string, configText: string): PinmuxConflict[] {
  if (!pinmuxText || !configText) return [];
  const enabled = new Set<string>();
  const intValues = new Map<string, number>();
  const macroValues = new Map<string, string>();
  for (const rawLine of configText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    const boolMatch = /^CONFIG_([A-Z0-9_]+)=y\b/.exec(trimmed);
    if (boolMatch) {
      enabled.add(boolMatch[1]);
      enabled.add(`CONFIG_${boolMatch[1]}`);
      intValues.set(boolMatch[1], 1);
      intValues.set(`CONFIG_${boolMatch[1]}`, 1);
      continue;
    }
    const intMatch = /^CONFIG_([A-Z0-9_]+)=(-?(?:0[xX][0-9A-Fa-f]+|[0-9]+))\b/.exec(trimmed);
    if (intMatch) {
      const rawNum = intMatch[2];
      const numVal = /0[xX]/i.test(rawNum) ? Number.parseInt(rawNum, 16) : Number.parseInt(rawNum, 10);
      if (Number.isFinite(numVal)) {
        intValues.set(intMatch[1], numVal);
        intValues.set(`CONFIG_${intMatch[1]}`, numVal);
        if (numVal !== 0) {
          enabled.add(intMatch[1]);
          enabled.add(`CONFIG_${intMatch[1]}`);
        }
      }
      continue;
    }
    const strMatch = /^CONFIG_([A-Z0-9_]+)="([^"]+)"/.exec(trimmed);
    if (strMatch) {
      const val = strMatch[2].trim();
      macroValues.set(strMatch[1], val);
      macroValues.set(`CONFIG_${strMatch[1]}`, val);
    }
  }

  const cleaned = stripCCommentsPreserveNewlines(pinmuxText);
  const lines = cleaned.split(/\r?\n/);
  const stack: Array<{ parentActive: boolean; taken: boolean; active: boolean; label: string }> = [];
  const claimsByPin = new Map<string, Array<{ line: number; func: string; owner: string }>>();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;

    let m: RegExpExecArray | null;
    if ((m = /^#\s*ifdef\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line))) {
      const parentActive = stack.length === 0 ? true : stack[stack.length - 1].active;
      const cond = enabled.has(m[1]);
      stack.push({ parentActive, taken: parentActive && cond, active: parentActive && cond, label: m[1] });
    } else if ((m = /^#\s*ifndef\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line))) {
      const parentActive = stack.length === 0 ? true : stack[stack.length - 1].active;
      const cond = !enabled.has(m[1]);
      stack.push({ parentActive, taken: parentActive && cond, active: parentActive && cond, label: `!${m[1]}` });
    } else if ((m = /^#\s*if\s+(.+)$/.exec(line))) {
      const parentActive = stack.length === 0 ? true : stack[stack.length - 1].active;
      const cond = evalPreprocessorExpr(m[1], enabled, intValues);
      stack.push({ parentActive, taken: parentActive && cond, active: parentActive && cond, label: m[1].trim() });
    } else if ((m = /^#\s*elif\s+(.+)$/.exec(line)) && stack.length > 0) {
      const top = stack[stack.length - 1];
      const cond = top.parentActive && !top.taken && evalPreprocessorExpr(m[1], enabled, intValues);
      top.active = cond;
      top.taken = top.taken || cond;
      top.label = m[1].trim();
    } else if (/^#\s*else\b/.test(line) && stack.length > 0) {
      const top = stack[stack.length - 1];
      top.active = top.parentActive && !top.taken;
      top.taken = true;
      top.label = `else(${top.label})`;
    } else if (/^#\s*endif\b/.test(line) && stack.length > 0) {
      stack.pop();
    } else if (stack.every((f) => f.active)) {
      const defPin = /^#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)\s+"(P[A-Z]\.\d+)"/.exec(line);
      if (defPin) {
        macroValues.set(defPin[1], defPin[2]);
        continue;
      }
      const defInt = /^#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)\s+(-?(?:0[xX][0-9A-Fa-f]+|[0-9]+))\b/.exec(line);
      if (defInt) {
        const rawNum = defInt[2];
        const numVal = /0[xX]/i.test(rawNum) ? Number.parseInt(rawNum, 16) : Number.parseInt(rawNum, 10);
        if (Number.isFinite(numVal)) {
          intValues.set(defInt[1], numVal);
          if (numVal !== 0) enabled.add(defInt[1]);
        }
        continue;
      }
      const pm = /\{\s*(\d+)\s*,\s*[^,]+,\s*[^,]+,\s*(?:"(P[A-Z]\.\d+)"|([A-Za-z_][A-Za-z0-9_]*))/.exec(line);
      if (pm) {
        const func = pm[1];
        const rawPin = pm[2] ?? (pm[3] ? macroValues.get(pm[3]) : undefined);
        const pin = rawPin && /^P[A-Z]\.\d+$/.test(rawPin) ? rawPin : null;
        if (!pin) continue;
        const owner = stack.map((f) => f.label).join(' & ');
        if (!owner) continue; // ignore unconditional fallback entries
        const arr = claimsByPin.get(pin) ?? [];
        if (!arr.some((c) => c.owner === owner && c.func === func)) {
          arr.push({ line: i + 1, func, owner });
        }
        claimsByPin.set(pin, arr);
      }
    }
  }

  const conflicts: PinmuxConflict[] = [];
  for (const [pin, claims] of claimsByPin.entries()) {
    const distinctOwners = new Set(claims.map((c) => c.owner));
    if (distinctOwners.size > 1) {
      conflicts.push({ pin, claims });
    }
  }
  return conflicts;
}

const POWER_OFF_FRAME_RE =
  /(?:(?:\b|0x|\\x)A0[\s:,-]*(?:0x|\\x)?01[\s:,-]*(?:0x|\\x)?00[\s:,-]*(?:0x|\\x)?A1\b|\bA00100A1\b)/i;
const POWER_CYCLE_COOLDOWN_MS = 10 * 60 * 1000;
const lastPowerOffBySession = new Map<string, number>();

const AIBURN_DIRECT_RESTART_RE =
  /(?:restart_aiburn\.ps1|Stop-Process\b[^\n;|&]*\bAiBurn\b|taskkill\b[^\n;|&]*\bAiBurn(?:\.exe)?\b)/i;
/** AiBurn may be (re)started at most once per 10 minutes, shared by direct restarts and restart-capable flash runs. */
const AIBURN_RESTART_COOLDOWN_MS = 10 * 60 * 1000;
const lastAiBurnRestartBySession = new Map<string, number>();

/**
 * Shared burn-phase guidance used by `hooks.ts`, `wsl/tools.ts` and mirrored in
 * `assets/agents/drvport-architect.md`: a first controlled reload is allowed, but
 * any failure/retry must use the no-restart `aiburn.mjs` operator helper instead of
 * rerunning the default `--reload-mode ini` flow (which kills and relaunches AiBurn).
 */
export const AIBURN_BURN_SAFE_PROTOCOL =
  '烧录安全协议：`d211-flash-auto.sh` 默认 `--reload-mode ini` 会强杀并重启 AiBurn——首次加载最多允许一次受控重启；此后任何失败/重试严禁再跑默认 ini 或再次重启 AiBurn（每次重试都重启 AiBurn 会把已连接设备打断成「未发现设备」，只能人工 iBOOT+RESET）。exit 2 /「未等到设备」多为重启后日志基线竞态（设备可能已连接）：不要重跑默认 ini；先 `AIB=$(ls -t logs/hm2b/*/driver-batch/aiburn.mjs | head -1); node "$AIB" --check`，再 `node "$AIB" --recover --start`（已连接可 UIA 点「开始」或 `--start-burn`，仅重进 BROM 用 `--reenter-brom`）；镜像已加载用 `--skip-reload`（已在 BROM 加 `--no-serial`）；仅当历史列表已有同名条目才用 `--reload-mode uia`（失败仍会回退 ini 重启）；严禁 `Stop-Process`/`taskkill`/`restart_aiburn.ps1` 强杀 AiBurn；烧完必须重拉 `serialhub`（`</dev/null >/dev/null 2>&1`）并用 `--check` 确认；确需再次重启须经用户确认并前置 `DEVECO_ALLOW_AIBURN_RESTART=1`；串口停滞先查/重拉 `serialhub`，0 字节按 `C3→C2→C1→C0` 二分回退定位。';

export function resetPowerCycleGuard(sessionId?: string): void {
  if (sessionId) {
    lastPowerOffBySession.delete(sessionId);
    lastAiBurnRestartBySession.delete(sessionId);
  } else {
    lastPowerOffBySession.clear();
    lastAiBurnRestartBySession.clear();
  }
}

/**
 * Prevent agents from blindly power-cycling the board relay (e.g. COM5 `A00100A1` / `0xA0,0x01,0x00,0xA1`)
 * repeatedly without checking whether `serialhub` simply needs restarting.
 */
export function guardPowerCycleCommand(
  sessionId: string | null | undefined,
  toolName: string,
  toolInput: unknown,
  nowMs = Date.now(),
): AntiFraudVerdict {
  if (!SHELL_SUBMIT_TOOL_RE.test(toolName.trim())) return { blocked: false };
  const cmd = extractCommandText(toolInput);
  if (!cmd || !POWER_OFF_FRAME_RE.test(cmd)) return { blocked: false };
  if (/\bDEVECO_ALLOW_POWER_CYCLE=1\b/.test(cmd)) return { blocked: false };

  const key = sessionId?.trim() || '__global__';
  const prev = lastPowerOffBySession.get(key);
  if (prev !== undefined && nowMs - prev < POWER_CYCLE_COOLDOWN_MS) {
    const elapsedSec = Math.round((nowMs - prev) / 1000);
    return {
      blocked: true,
      code: 'DRVPORT_POWER_CYCLE_SPAM',
      reason: `拦截重复断电指令（距上次 COM5 断电仅 ${elapsedSec}s，冷却期 600s）：严禁反复断电/上电折腾开发板或重启 AiBurn！请先检查 \`serialhub\` 进程与 \`status.txt\`（\`open=1\`），必要时仅重拉 \`serialhub\` 后直接发回车 / \`version\` / \`help\` 进入 \`aic />\`；如确需再次硬断电，请向用户说明原因并前置 \`DEVECO_ALLOW_POWER_CYCLE=1\`。`,
    };
  }
  lastPowerOffBySession.set(key, nowMs);
  return { blocked: false };
}

function buildAiBurnRestartBlockReason(
  elapsedSec: number | null,
  analysis: AiBurnRestartAnalysis,
): string {
  const head =
    elapsedSec !== null
      ? `拦截重复重启 AiBurn 指令（距上次重启仅 ${elapsedSec}s，10 分钟重启预算 600s 内仅允许 1 次重启）`
      : `拦截单条命令中的多次 AiBurn 重启（共 ${analysis.restartCount} 次重启，10 分钟重启预算 600s 内仅允许 1 次）`;
  return (
    `${head}：\`d211-flash-auto.sh\` 默认 \`--reload-mode ini\` 每次调用都会 \`Stop-Process\` 强杀并重启 AiBurn；` +
    'exit 2「未等到设备」多为重启后的日志基线竞态（设备其实已连接），严禁再跑默认 ini 重试，否则会把设备打断成「未发现设备」，只能人工 iBOOT+RESET。请改用安全恢复协议：\n' +
    '1) 镜像已在 AiBurn 加载：改用 `d211-flash-auto.sh <img...> --skip-reload`（不重启 AiBurn；已在 BROM 加 `--no-serial`）；\n' +
    '2) 只读诊断：`node logs/hm2b/<run>/driver-batch/aiburn.mjs --check`（或 `AIB=$(ls -t logs/hm2b/*/driver-batch/aiburn.mjs | head -1); node "$AIB" --check`），再按提示执行 `--recover --start`（仅重进 BROM 用 `--recover` / `--reenter-brom`，已连接后 UIA 点「开始」或 `--start-burn`）；\n' +
    '3) `--reload-mode uia` 仅在 AiBurn 历史列表已有同名条目时可用（失败仍会回退 ini 重启，同样消耗重启预算）；\n' +
    '4) 烧录成功后必须重启 `serialhub` 并用 `--check` 确认；严禁 `Stop-Process` / `taskkill` / `restart_aiburn.ps1` 强杀 AiBurn；\n' +
    '5) 确需再次重启 AiBurn，必须向用户说明并前置 `DEVECO_ALLOW_AIBURN_RESTART=1`。'
  );
}

/**
 * Prevent agents from repeatedly killing/restarting AiBurn in a tight loop.
 *
 * A 10-minute restart budget is shared by BOTH:
 * - direct restarts (`restart_aiburn.ps1`, `Stop-Process AiBurn`, `taskkill AiBurn`); and
 * - restart-capable `d211-flash-auto.sh` runs: default / `--reload-mode ini` (always
 *   restarts AiBurn) and `--reload-mode uia` (falls back to ini reload on failure).
 *
 * `--skip-reload` never restarts AiBurn and is always allowed; `--check`, `--set`,
 * `--help` and `FLASH_DRYRUN=1` decision runs have no restart side effect and are
 * ignored (they neither block nor consume the budget). Echo/grep/cat examples,
 * heredoc bodies and shell comments are never treated as executable invocations.
 */
export function guardAiBurnRestartCommand(
  sessionId: string | null | undefined,
  toolName: string,
  toolInput: unknown,
  nowMs = Date.now(),
): AntiFraudVerdict {
  if (!SHELL_SUBMIT_TOOL_RE.test(toolName.trim())) return { blocked: false };
  const cmd = extractCommandText(toolInput);
  if (!cmd) return { blocked: false };

  const analysis = analyzeAiBurnRestartCommands(cmd);
  if (analysis.restartCount === 0) return { blocked: false };
  // Explicit, real `DEVECO_ALLOW_AIBURN_RESTART=1` assignment in the command bypasses the budget.
  if (analysis.allowOverride) return { blocked: false };

  const key = sessionId?.trim() || '__global__';
  const prev = lastAiBurnRestartBySession.get(key);
  const withinCooldown = prev !== undefined && nowMs - prev < AIBURN_RESTART_COOLDOWN_MS;
  if (withinCooldown || analysis.restartCount > 1) {
    const elapsedSec = prev !== undefined ? Math.max(0, Math.round((nowMs - prev) / 1000)) : null;
    return {
      blocked: true,
      code: 'DRVPORT_AIBURN_RESTART_SPAM',
      reason: buildAiBurnRestartBlockReason(elapsedSec, analysis),
    };
  }
  // Only an allowed restart consumes the budget; blocked attempts must not extend the cooldown.
  lastAiBurnRestartBySession.set(key, nowMs);
  return { blocked: false };
}

export function extractCommandText(toolInput: unknown): string | null {
  if (typeof toolInput === 'string') return toolInput;
  if (!toolInput || typeof toolInput !== 'object') return null;
  const obj = toolInput as Record<string, unknown>;
  for (const key of ['command', 'CommandLine', 'cmd', 'script', 'input']) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return val;
    }
  }
  return null;
}

export function extractCommandSessionId(commandText: string): string | null {
  const m = /--session-id(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s"'`]+))/.exec(commandText);
  return m ? (m[1] || m[2] || m[3] || '').trim() || null : null;
}

export function extractCommandProjectRoot(commandText: string): string | null {
  const m = /--project-root(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s"'`]+))/.exec(commandText);
  return m ? (m[1] || m[2] || m[3] || '').trim() || null : null;
}

/**
 * Extract the last `cd <dir>` preceding `hm2b ... submit` (e.g. `cd /root/work/d21x && node .hm2b/bin/hm2b.js submit`).
 * Skips `cd -` and shell variables (`$DIR`).
 */
export function extractCommandCdDir(commandText: string): string | null {
  const submitIdx = commandText.search(HM2B_SUBMIT_RE);
  const prefix = submitIdx >= 0 ? commandText.slice(0, submitIdx) : commandText;
  // Also accept `cd` right after a wrapper quote (`bash -lc "cd /x && ..."`).
  const cdRe = /(?:^|&&|;|\r?\n|["'`])\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s"'`;|&]+))\s*(?=&&|;|\r?\n)/g;
  let last: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = cdRe.exec(prefix)) !== null) {
    const dir = (m[1] || m[2] || m[3] || '').trim();
    if (!dir || dir === '-' || dir.includes('$')) continue;
    last = dir;
  }
  return last;
}

export interface DriverBatchCommandTrigger {
  /** `hm2b` = the 23-step runner; `driver-batch` = the per-driver companion main.mjs. */
  kind: 'hm2b' | 'driver-batch';
  action: 'run' | 'submit' | 'resume' | 'compile' | 'auto';
  /** Arguments following the subcommand/action flag. */
  args: string[];
}

const NODE_VALUE_FLAGS = new Set([
  '-r', '--require', '--loader', '--experimental-loader', '--import', '--env-file', '--env-file-if-exists',
  '-C', '--conditions', '--input-type', '--title', '--inspect-port',
]);
const HM2B_VALUE_FLAGS = new Set([
  '--project-root', '--session-id', '--step', '--reason-code', '--note', '--reuse-baseline', '--drivers',
  '--baseline-run', '--run-id', '--max-attempts',
]);

/** Drop here-document bodies so examples printed inside `cat <<EOF` never look executable. */
function stripHeredocBodies(command: string): string {
  const lines = command.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    out.push(line);
    const m = /(?<!<)<<(?!<)-?\s*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][A-Za-z0-9_-]*))/.exec(line);
    if (!m) continue;
    const marker = m[1] ?? m[2] ?? m[3];
    let j = i + 1;
    while (j < lines.length && lines[j].replace(/^\t+/, '') !== marker) j += 1;
    i = j; // skip body + terminator
  }
  return out.join('\n');
}

/**
 * Minimal POSIX-ish tokenizer: strips quotes, handles escapes, splits on shell
 * control operators/newlines, and keeps `$VAR` text for late expansion.
 */
function tokenizeShellSegments(command: string): string[][] {
  const segments: string[][] = [];
  let tokens: string[] = [];
  let cur = '';
  let has = false;
  const pushTok = () => {
    if (has) {
      tokens.push(cur);
      cur = '';
      has = false;
    }
  };
  const endSeg = () => {
    pushTok();
    if (tokens.length) segments.push(tokens);
    tokens = [];
  };
  let i = 0;
  while (i < command.length) {
    const ch = command[i];
    if (ch === '\\' && command[i + 1] === '\n') {
      i += 2;
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) {
      cur += command[i + 1];
      has = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      has = true;
      i += 1;
      while (i < command.length && command[i] !== "'") {
        cur += command[i];
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      has = true;
      i += 1;
      while (i < command.length && command[i] !== '"') {
        if (command[i] === '\\' && i + 1 < command.length && ['"', '\\', '$', '`'].includes(command[i + 1])) {
          cur += command[i + 1];
          i += 2;
        } else {
          cur += command[i];
          i += 1;
        }
      }
      i += 1;
      continue;
    }
    if (ch === '#' && !has) {
      while (i < command.length && command[i] !== '\n') i += 1;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      pushTok();
      i += 1;
      continue;
    }
    if (ch === '\n') {
      endSeg();
      i += 1;
      continue;
    }
    if (ch === '&' || ch === '|' || ch === ';' || ch === '(' || ch === ')') {
      endSeg();
      i += command[i + 1] === ch ? 2 : 1;
      continue;
    }
    if (ch === '>' || ch === '<') {
      // Redirections are not commands; skip the operator (and fd prefix already buffered).
      pushTok();
      i += 1;
      while (i < command.length && (command[i] === ch || command[i] === '&' || command[i] === '|')) i += 1;
      continue;
    }
    cur += ch;
    has = true;
    i += 1;
  }
  endSeg();
  return segments;
}

function expandShellVars(token: string, vars: Map<string, string>): string {
  return token.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (raw, a?: string, b?: string) => {
    const value = vars.get(a ?? b ?? '');
    return value === undefined ? raw : value;
  });
}

function posixBasename(token: string): string {
  const norm = token.replace(/\\/g, '/').replace(/\/+$/, '');
  return norm.split('/').pop() ?? '';
}

function hm2bSubcommand(args: string[]): string | null {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') {
      return args[i + 1] ?? null;
    }
    if (arg.startsWith('-')) {
      if (HM2B_VALUE_FLAGS.has(arg)) i += 1;
      continue;
    }
    return arg;
  }
  return null;
}

function classifyBatchScript(scriptToken: string, rest: string[], cwd: string): DriverBatchCommandTrigger | null {
  const norm = scriptToken.replace(/\\/g, '/');
  const base = posixBasename(norm);
  if (base === 'hm2b.js' || base === 'hm2b.mjs' || base === 'hm2b') {
    const action = hm2bSubcommand(rest);
    if (action === 'run' || action === 'submit' || action === 'resume') {
      const idx = rest.indexOf(action);
      return { kind: 'hm2b', action, args: idx >= 0 ? rest.slice(idx + 1) : [] };
    }
    return null;
  }
  const cwdNorm = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  const inBatchDir = /(?:^|\/)driver-batch\/main\.mjs$/.test(norm) ||
    (base === 'main.mjs' && /(?:^|\/)driver-batch$/.test(cwdNorm));
  if (!inBatchDir) return null;
  const flag = rest.find((arg) => arg === '--compile' || arg === '--auto');
  if (!flag) return null;
  return { kind: 'driver-batch', action: flag === '--compile' ? 'compile' : 'auto', args: rest };
}

/**
 * Recognize commands that actually EXECUTE the hm2b runner (`run|submit|resume`)
 * or the per-driver companion (`driver-batch/main.mjs --compile|--auto`).
 *
 * Handles `cd ... &&`, env assignments/`env`, `bash -lc "..."`, `npx`/`node`,
 * quoted/absolute/relative paths and simple `VAR=...; node "$VAR" ...` usage.
 * Mentions inside `echo`, `grep`, `cat` heredocs, or read-only examples are
 * never treated as executable triggers.
 */
export function detectDriverBatchCommands(command: string): DriverBatchCommandTrigger[] {
  if (!command || !/hm2b|main\.mjs|driver-batch/i.test(command)) return [];
  const vars = new Map<string, string>();
  const cwd = { value: '' };
  const found: DriverBatchCommandTrigger[] = [];
  const visit = (raw: string): void => {
    const segments = tokenizeShellSegments(stripHeredocBodies(raw));
    for (const segment of segments) {
      const seg = segment.map((token) => expandShellVars(token, vars));
      let i = 0;
      let stop = false;
      // Resolve shell wrappers/env prefixes so only the real executable is inspected.
      while (i < seg.length && !stop) {
        const tok = seg[i];
        if (!tok) {
          i += 1;
          continue;
        }
        if (/^\d*(?:>>?|<)$/.test(tok)) {
          i += 2;
          continue;
        }
        if (tok === '--') {
          i += 1;
          continue;
        }
        const assign = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(tok);
        if (assign) {
          vars.set(assign[1], assign[2]);
          i += 1;
          continue;
        }
        if (tok === 'export' || tok === 'local' || tok === 'declare' || tok === 'readonly' || tok === 'typeset') {
          for (let j = i + 1; j < seg.length; j += 1) {
            const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(seg[j]);
            if (m) vars.set(m[1], m[2]);
          }
          stop = true;
          break;
        }
        if (tok === 'cd' || tok === 'pushd') {
          const target = seg[i + 1];
          if (target && !target.startsWith('-') && !target.includes('$')) cwd.value = target;
          stop = true;
          break;
        }
        if (tok === 'env') {
          i += 1;
          while (i < seg.length && (seg[i].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(seg[i]))) {
            if (['-u', '--unset', '-C', '--chdir'].includes(seg[i])) i += 2;
            else i += 1;
          }
          continue;
        }
        if (tok === 'command' || tok === 'builtin' || tok === 'exec' || tok === 'nohup' || tok === 'time') {
          i += 1;
          continue;
        }
        if (tok === 'sudo') {
          i += 1;
          while (i < seg.length && seg[i].startsWith('-')) {
            if (['-u', '-g', '-p', '-h', '-C'].includes(seg[i])) i += 2;
            else i += 1;
          }
          continue;
        }
        if (tok === 'timeout') {
          i += 1;
          while (i < seg.length && seg[i].startsWith('-')) {
            if (['-s', '-k', '--signal', '--kill-after'].includes(seg[i])) i += 2;
            else i += 1;
          }
          if (i < seg.length) i += 1; // duration
          continue;
        }
        if (tok === 'nice') {
          i += 1;
          if (seg[i] === '-n' && i + 1 < seg.length) i += 2;
          else if (i < seg.length && /^-?\d+$/.test(seg[i])) i += 1;
          continue;
        }
        if (tok === 'stdbuf') {
          i += 1;
          while (i < seg.length && seg[i].startsWith('-')) {
            if (['-i', '-o', '-e'].includes(seg[i]) && i + 1 < seg.length) i += 2;
            else i += 1;
          }
          continue;
        }
        if (tok === 'exec') {
          i += 1;
          continue;
        }
        break;
      }
      if (stop || i >= seg.length) continue;
      const exeToken = seg[i];
      const exe = posixBasename(exeToken);
      const args = seg.slice(i + 1);
      if (['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(exe)) {
        for (let k = 0; k < args.length; k += 1) {
          const arg = args[k];
          if (arg === '--') break;
          if (/^-[A-Za-z]*c[A-Za-z]*$/.test(arg)) {
            const inner = args[k + 1];
            if (inner) visit(inner);
            break;
          }
          if (!arg.startsWith('-')) break;
        }
        continue;
      }
      if (['node', 'nodejs', 'npx', 'pnpx', 'bun', 'bunx'].includes(exe)) {
        const isNpx = exe === 'npx' || exe === 'pnpx' || exe === 'bunx';
        let j = 0;
        if (isNpx) {
          while (j < args.length && args[j].startsWith('-')) {
            if (['-p', '--package'].includes(args[j])) j += 2;
            else if (['-c', '--call'].includes(args[j])) {
              j = args.length;
              break;
            } else j += 1;
          }
        } else {
          let evalMode = false;
          while (j < args.length) {
            const arg = args[j];
            if (arg === '--') {
              j += 1;
              break;
            }
            if (!arg.startsWith('-')) break;
            if (['-e', '--eval', '-p', '--print', '-pe'].includes(arg)) {
              evalMode = true;
              break;
            }
            if (NODE_VALUE_FLAGS.has(arg)) {
              j += 2;
              continue;
            }
            j += 1;
          }
          if (evalMode) continue;
        }
        if (j >= args.length) continue;
        const trigger = classifyBatchScript(args[j], args.slice(j + 1), cwd.value);
        if (trigger) found.push(trigger);
        continue;
      }
      // Direct executable (`./hm2b.js run`, `hm2b submit`, `.../driver-batch/main.mjs --compile`).
      const direct = classifyBatchScript(exeToken, args, cwd.value);
      if (direct) found.push(direct);
    }
  };
  visit(command);
  return found;
}

/** First executable trigger in a shell command, or null for examples/read-only mentions. */
export function detectDriverBatchCommand(command: string): DriverBatchCommandTrigger | null {
  return detectDriverBatchCommands(command)[0] ?? null;
}

/** One real (executed, not echoed/grepped) `d211-flash-auto.sh` invocation found in a command. */
export interface FlashAutoInvocation {
  /** Script path as resolved by the shell (quotes removed). */
  script: string;
  /** Arguments passed to the script (excluding the script itself). */
  args: string[];
  /**
   * Normalized mode:
   * - `ini` (default / `--reload-mode ini`): always restarts AiBurn;
   * - `uia` (`--reload-mode uia`): restart-capable, may fall back to ini restart;
   * - `skip-reload`: never restarts AiBurn, always allowed;
   * - `check` / `set` / `help` / `dryrun`: no reload side effect, ignored by the budget.
   */
  mode: 'ini' | 'uia' | 'skip-reload' | 'check' | 'set' | 'help' | 'dryrun';
  /** Whether this invocation consumes the shared AiBurn restart budget. */
  restartCapable: boolean;
}

/** Full AiBurn restart analysis of a shell command, shared by the guard and tests. */
export interface AiBurnRestartAnalysis {
  /** Count of direct `restart_aiburn.ps1` / `Stop-Process AiBurn` / `taskkill AiBurn` executions. */
  directRestartCount: number;
  /** Every real `d211-flash-auto.sh` invocation (including read-only / `--skip-reload` modes). */
  flashInvocations: FlashAutoInvocation[];
  /** Subset of `flashInvocations` that restart, or may fall back to restarting, AiBurn. */
  flashRestarts: FlashAutoInvocation[];
  /** `directRestartCount + flashRestarts.length`; all share the same 10-minute budget. */
  restartCount: number;
  /** True only when the command really assigns `DEVECO_ALLOW_AIBURN_RESTART=1` (not comments/echo/heredoc text). */
  allowOverride: boolean;
}

interface ResolvedAiBurnCommand {
  exeToken: string;
  /** Lowercased executable basename. */
  exe: string;
  args: string[];
  dryRun: boolean;
}

const AIBURN_SHELL_BASENAMES = new Set([
  'bash', 'bash.exe', 'sh', 'sh.exe', 'zsh', 'zsh.exe', 'dash', 'dash.exe', 'ksh', 'ksh.exe',
]);
const AIBURN_POWERSHELL_BASENAMES = new Set(['powershell', 'powershell.exe', 'pwsh', 'pwsh.exe']);
const AIBURN_CMD_BASENAMES = new Set(['cmd', 'cmd.exe']);
const AIBURN_WSL_BASENAMES = new Set(['wsl', 'wsl.exe']);
const AIBURN_FLASH_SCRIPT = 'd211-flash-auto.sh';

function isFlashAutoScriptToken(token: string): boolean {
  const norm = token.replace(/\\/g, '/').toLowerCase();
  return norm === AIBURN_FLASH_SCRIPT || norm.endsWith(`/${AIBURN_FLASH_SCRIPT}`) || norm.endsWith(AIBURN_FLASH_SCRIPT);
}

/**
 * Commands that only print / search / read their arguments. A mention of
 * `restart_aiburn.ps1` / `Stop-Process AiBurn` inside their arguments is never executable.
 */
const AIBURN_INERT_MENTION_EXES = new Set([
  'echo', 'echo.exe', 'printf', 'printf.exe', 'write-output', 'write-host',
  'grep', 'grep.exe', 'egrep', 'fgrep', 'rg', 'rg.exe', 'ag', 'ack', 'findstr', 'select-string',
  'cat', 'cat.exe', 'get-content', 'gc', 'type', 'more', 'less', 'head', 'tail', 'sed', 'awk',
  'nl', 'wc', 'sort', 'uniq', 'tr', 'cut', 'tee', 'ls', 'dir', 'get-childitem', 'gci', 'find',
  'stat', 'file', 'strings', 'which', 'where', 'where.exe', 'git', 'diff', 'cmp', 'od', 'xxd',
  'hexdump', 'man', 'help', 'history',
]);

/** Index of a shell `-c`/`-lc` style command flag (the next arg is the inner script), or -1 for script mode. */
function aiBurnShellCommandFlagIndex(args: string[]): number {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') return -1;
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(arg)) return i;
    if (['-o', '+o', '-O', '+O', '--rcfile', '--init-file'].includes(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith('-') || arg.startsWith('+')) continue;
    return -1;
  }
  return -1;
}

/** Index of the script operand for `bash script.sh args...` (skipping shell options), or -1. */
function aiBurnShellScriptIndex(args: string[]): number {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') return i + 1 < args.length ? i + 1 : -1;
    if (['-o', '+o', '-O', '+O', '--rcfile', '--init-file'].includes(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith('-') || arg.startsWith('+')) continue;
    return i;
  }
  return -1;
}

/** Index of PowerShell's `-Command` flag, or -1 for `-File` / encoded / no inline command. */
function aiBurnPowershellCommandFlagIndex(args: string[]): number {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i].toLowerCase();
    if (/^[-/](?:c|co|com|comm|comma|comman|command)$/.test(arg)) return i;
    if (/^[-/](?:f|fi|fil|file|e|ec|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)$/.test(arg)) {
      return -1;
    }
  }
  return -1;
}

/** Tokens that follow WSL's own options (e.g. `-d <distro>`, `--cd <dir>`) and form the inner command. */
function aiBurnWslCommandTokens(args: string[]): string[] {
  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg === '--') {
      i += 1;
      break;
    }
    if (arg === '-e' || arg === '--exec') {
      i += 1;
      break;
    }
    if (['-d', '--distribution', '-u', '--user', '--cd', '--shell-type', '--hostname'].includes(arg)) {
      i += 2;
      continue;
    }
    if (arg.startsWith('-')) {
      i += 1;
      continue;
    }
    break;
  }
  return args.slice(i);
}

function normalizeFlashAutoInvocation(script: string, args: string[], dryRun: boolean): FlashAutoInvocation {
  let help = false;
  let check = false;
  let set = false;
  let skipReload = false;
  let reloadMode: 'ini' | 'uia' = 'ini';
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--check') {
      check = true;
      continue;
    }
    if (arg === '--set') {
      set = true;
      i += 1;
      continue;
    }
    if (arg === '--skip-reload') {
      skipReload = true;
      continue;
    }
    if (arg === '--reload-mode') {
      reloadMode = args[i + 1] === 'uia' ? 'uia' : 'ini';
      i += 1;
      continue;
    }
    if (arg === '--reload-mode=uia') {
      reloadMode = 'uia';
      continue;
    }
    if (arg === '--reload-mode=ini') {
      reloadMode = 'ini';
      continue;
    }
    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }
    if (['--com', '--brom-wait', '--burn-wait'].includes(arg)) {
      i += 1;
      continue;
    }
  }
  let mode: FlashAutoInvocation['mode'];
  if (help) mode = 'help';
  else if (check) mode = 'check';
  else if (set) mode = 'set';
  else if (dryRun) mode = 'dryrun';
  else if (skipReload) mode = 'skip-reload';
  else mode = reloadMode;
  return { script, args, mode, restartCapable: mode === 'ini' || mode === 'uia' };
}

/**
 * Pure parser: resolve real executable commands (wrappers, env prefixes, `cd &&`,
 * `bash -lc "..."`, PowerShell `-Command`, `cmd /c`, WSL), then report every
 * `d211-flash-auto.sh` invocation with its normalized reload mode.
 *
 * Mentions inside `echo`/`grep`/`cat`, heredoc bodies, comments or editor commands
 * are not executable and produce no entries.
 */
export function analyzeFlashAutoCommands(command: string): FlashAutoInvocation[] {
  return analyzeAiBurnRestartCommands(command).flashInvocations;
}

/**
 * Pure parser for the AiBurn restart guard: counts direct restarts and
 * restart-capable `d211-flash-auto.sh` invocations, and reports the explicit
 * `DEVECO_ALLOW_AIBURN_RESTART=1` override only when it is really assigned.
 */
export function analyzeAiBurnRestartCommands(command: string): AiBurnRestartAnalysis {
  const empty: AiBurnRestartAnalysis = {
    directRestartCount: 0,
    flashInvocations: [],
    flashRestarts: [],
    restartCount: 0,
    allowOverride: false,
  };
  if (!command || !/d211-flash-auto|restart_aiburn|Stop-Process|taskkill|AiBurn/i.test(command)) return empty;

  const leaves: ResolvedAiBurnCommand[] = [];
  let allowOverride = false;

  const visit = (raw: string, inheritedVars: Map<string, string>): void => {
    const vars = new Map(inheritedVars);
    const recordAssignment = (name: string, value: string): void => {
      vars.set(name, value);
      if (name === 'DEVECO_ALLOW_AIBURN_RESTART' && value === '1') allowOverride = true;
    };
    const pushLeaf = (exeToken: string, exe: string, args: string[]): void => {
      leaves.push({ exeToken, exe, args, dryRun: vars.get('FLASH_DRYRUN') === '1' });
    };

    const handleSimple = (rawTokens: string[]): void => {
      const seg = rawTokens.map((token) => expandShellVars(token, vars));
      let i = 0;
      let stop = false;
      // Resolve env prefixes / wrappers so only the real executable is inspected.
      while (i < seg.length && !stop) {
        const tok = seg[i];
        if (!tok) {
          i += 1;
          continue;
        }
        if (/^\d*(?:>>?|<)$/.test(tok)) {
          i += 2;
          continue;
        }
        const assign = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(tok);
        if (assign) {
          recordAssignment(assign[1], assign[2]);
          i += 1;
          continue;
        }
        if (['export', 'local', 'declare', 'readonly', 'typeset'].includes(tok)) {
          for (let j = i + 1; j < seg.length; j += 1) {
            const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(seg[j]);
            if (m) recordAssignment(m[1], m[2]);
          }
          stop = true;
          break;
        }
        if (tok === 'cd' || tok === 'pushd') {
          stop = true;
          break;
        }
        if (tok === 'env') {
          i += 1;
          while (i < seg.length && (seg[i].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(seg[i]))) {
            const envAssign = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(seg[i]);
            if (envAssign) {
              recordAssignment(envAssign[1], envAssign[2]);
              i += 1;
              continue;
            }
            if (['-u', '--unset', '-C', '--chdir', '-S', '--split-string'].includes(seg[i])) i += 2;
            else i += 1;
          }
          continue;
        }
        if (tok === 'command') {
          let j = i + 1;
          let queryOnly = false;
          while (j < seg.length && seg[j].startsWith('-')) {
            if (['-v', '-V'].includes(seg[j])) queryOnly = true;
            j += 1;
          }
          if (queryOnly) {
            stop = true;
            break;
          }
          i = j;
          continue;
        }
        if (['builtin', 'exec', 'nohup'].includes(tok)) {
          i += 1;
          continue;
        }
        if (tok === 'time') {
          i += 1;
          while (i < seg.length && seg[i] === '-p') i += 1;
          continue;
        }
        if (tok === 'setsid') {
          i += 1;
          while (i < seg.length && seg[i].startsWith('-')) i += 1;
          continue;
        }
        if (tok === 'sudo') {
          i += 1;
          while (i < seg.length && seg[i].startsWith('-')) {
            if (['-u', '-g', '-p', '-h', '-C'].includes(seg[i])) i += 2;
            else i += 1;
          }
          continue;
        }
        if (tok === 'timeout') {
          i += 1;
          while (i < seg.length && seg[i].startsWith('-')) {
            if (['-s', '-k', '--signal', '--kill-after'].includes(seg[i])) i += 2;
            else i += 1;
          }
          if (i < seg.length) i += 1; // duration
          continue;
        }
        if (tok === 'nice') {
          i += 1;
          if (seg[i] === '-n' && i + 1 < seg.length) i += 2;
          else if (i < seg.length && /^-?\d+$/.test(seg[i])) i += 1;
          continue;
        }
        if (tok === 'stdbuf') {
          i += 1;
          while (i < seg.length && seg[i].startsWith('-')) {
            if (['-i', '-o', '-e'].includes(seg[i]) && i + 1 < seg.length) i += 2;
            else i += 1;
          }
          continue;
        }
        if (tok === 'watch') {
          i += 1;
          while (i < seg.length && seg[i].startsWith('-')) {
            if (['-n', '--interval'].includes(seg[i])) i += 2;
            else i += 1;
          }
          continue;
        }
        break;
      }
      if (stop || i >= seg.length) return;
      const exeToken = seg[i];
      const exe = posixBasename(exeToken).toLowerCase();
      const args = seg.slice(i + 1);

      if (AIBURN_SHELL_BASENAMES.has(exe)) {
        const flagIdx = aiBurnShellCommandFlagIndex(args);
        if (flagIdx >= 0) {
          const inner = args[flagIdx + 1];
          if (inner !== undefined) visit(inner, vars);
          return;
        }
        pushLeaf(exeToken, exe, args);
        return;
      }
      if (AIBURN_POWERSHELL_BASENAMES.has(exe)) {
        const flagIdx = aiBurnPowershellCommandFlagIndex(args);
        if (flagIdx >= 0) {
          const rest = args.slice(flagIdx + 1);
          if (rest.length === 1) visit(rest[0], vars);
          else if (rest.length > 1) handleSimple(rest);
          return;
        }
        pushLeaf(exeToken, exe, args);
        return;
      }
      if (AIBURN_CMD_BASENAMES.has(exe)) {
        const flagIdx = args.findIndex((arg) => /^\/[ck]$/i.test(arg));
        if (flagIdx >= 0) {
          const rest = args.slice(flagIdx + 1);
          if (rest.length === 1) visit(rest[0], vars);
          else if (rest.length > 1) handleSimple(rest);
          return;
        }
        pushLeaf(exeToken, exe, args);
        return;
      }
      if (AIBURN_WSL_BASENAMES.has(exe)) {
        const tail = aiBurnWslCommandTokens(args);
        if (tail.length > 0) handleSimple(tail);
        return;
      }
      pushLeaf(exeToken, exe, args);
    };

    for (const tokens of tokenizeShellSegments(stripHeredocBodies(raw))) handleSimple(tokens);
  };

  visit(command, new Map());

  const flashInvocations: FlashAutoInvocation[] = [];
  let directRestartCount = 0;
  for (const leaf of leaves) {
    if (!AIBURN_INERT_MENTION_EXES.has(leaf.exe)) {
      const text = [leaf.exeToken, ...leaf.args].join(' ');
      if (AIBURN_DIRECT_RESTART_RE.test(text)) directRestartCount += 1;
    }
    let script: string | null = null;
    let scriptArgs: string[] = [];
    if (isFlashAutoScriptToken(leaf.exeToken)) {
      script = leaf.exeToken;
      scriptArgs = leaf.args;
    } else if (AIBURN_SHELL_BASENAMES.has(leaf.exe)) {
      const idx = aiBurnShellScriptIndex(leaf.args);
      if (idx >= 0 && isFlashAutoScriptToken(leaf.args[idx])) {
        script = leaf.args[idx];
        scriptArgs = leaf.args.slice(idx + 1);
      }
    } else if (leaf.exe === '.' || leaf.exe === 'source') {
      const target = leaf.args[0];
      if (target && isFlashAutoScriptToken(target)) {
        script = target;
        scriptArgs = leaf.args.slice(1);
      }
    }
    if (script) flashInvocations.push(normalizeFlashAutoInvocation(script, scriptArgs, leaf.dryRun));
  }

  const flashRestarts = flashInvocations.filter((invocation) => invocation.restartCapable);
  return {
    directRestartCount,
    flashInvocations,
    flashRestarts,
    restartCount: directRestartCount + flashRestarts.length,
    allowOverride,
  };
}

export function extractHm2bSubmitStep(toolName: string, toolInput: unknown): string | null {
  if (!SHELL_SUBMIT_TOOL_RE.test(toolName.trim())) return null;
  const cmd = extractCommandText(toolInput);
  if (!cmd) return null;
  // Only an actual `hm2b ... submit` execution is guarded; `echo`/`grep`/read-only
  // examples that merely mention the runner are ignored.
  const submit = detectDriverBatchCommands(cmd).find((t) => t.kind === 'hm2b' && t.action === 'submit');
  if (!submit) return null;
  const m = STEP_FLAG_RE.exec(submit.args.join(' '));
  return m ? m[1].toLowerCase() : '__unknown__';
}

export function detectPinmuxAndKconfigConflicts(
  configText: string,
  commandText = '',
  pinmuxText?: string | null,
  pinmuxSource?: string | null,
): string[] {
  const issues: string[] = [];
  if (!configText || !configText.trim()) return issues;

  const coveredPins = new Set<string>();
  if (pinmuxText && pinmuxText.trim()) {
    const label = pinmuxSource || 'pinmux.c';
    for (const conflict of parsePinmuxConflicts(pinmuxText, configText)) {
      coveredPins.add(conflict.pin);
      const summary = conflict.claims
        .map((c) => `${c.owner} (func=${c.func}, L${c.line})`)
        .join(' vs ');
      issues.push(`${conflict.pin} 存在多外设引脚复用冲突（${label}）：${summary}`);
    }
  }

  for (const rule of PINMUX_CONFLICT_RULES) {
    const pinId = rule.pin.split(/\s+/)[0];
    if (coveredPins.has(pinId)) continue;
    if (isConfigEnabled(configText, rule.uartKey) && isConfigEnabled(configText, rule.badKey)) {
      issues.push(`${rule.badKey}=y 与 ${rule.uartKey}=y 冲突（${rule.pin}）：${rule.detail}`);
    }
  }

  const allowSpienc = /\bDEVECO_ALLOW_SPIENC_QSPI0=1\b/.test(commandText);
  if (
    !allowSpienc &&
    isConfigEnabled(configText, 'CONFIG_AIC_SPIENC_QSPI0') &&
    isConfigEnabled(configText, 'CONFIG_AIC_QSPI0_DEVICE_SPINAND')
  ) {
    issues.push(
      'CONFIG_AIC_SPIENC_QSPI0=y 在 SPI-NAND（CONFIG_AIC_QSPI0_DEVICE_SPINAND=y）未加密镜像上可能导致启动/Flash 读取异常；如确认硬件已启用加密烧录，请显式前置 DEVECO_ALLOW_SPIENC_QSPI0=1。',
    );
  }
  return issues;
}

export function detectPlaceholderEvidence(text: string): string | null {
  if (!text) return null;
  const m = PLACEHOLDER_EVIDENCE_RE.exec(text);
  return m ? m[0] : null;
}

export function detectIncompleteConsume(text: string): string | null {
  if (!text) return null;
  const m = INCOMPLETE_CONSUME_RE.exec(text);
  return m ? m[0] : null;
}

interface SecondaryConfigProbe {
  text: string;
  source: string;
  pinmuxText: string | null;
  pinmuxSource: string | null;
}

interface AntiFraudProbeData extends SubmissionEvidence {
  runId: string | null;
  resolvedStep: string | null;
  evidenceText: string | null;
  burnSilent: boolean;
  configText: string | null;
  configSource: string | null;
  secondaryConfigText: string | null;
  secondaryConfigSource: string | null;
  secondaryPinmuxText: string | null;
  secondaryPinmuxSource: string | null;
  secondaryConfigs?: SecondaryConfigProbe[];
  pinmuxText: string | null;
  pinmuxSource: string | null;
}

const ANTI_FRAUD_PROBE_SCRIPT = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const root = process.cwd();
let step = process.argv[2] || '';
const sessionId = process.argv[3] || '';

function readTextSafe(p, maxBytes = 512 * 1024) {
  try {
    if (!fs.existsSync(p)) return null;
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > maxBytes) return null;
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

const out = {
  root,
  runId: null,
  resolvedStep: null,
  evidenceText: null,
  burnSilent: false,
  facts: {},
  finalRows: [],
  inventory: [],
  plans: [],
  configText: null,
  configSource: null,
  secondaryConfigText: null,
  secondaryConfigSource: null,
  secondaryPinmuxText: null,
  secondaryPinmuxSource: null,
  secondaryConfigs: [],
  pinmuxText: null,
  pinmuxSource: null,
};

try {
  const latest = JSON.parse(fs.readFileSync(path.join(root, '.hm2b', 'latest.json'), 'utf8'));
  const route = sessionId && latest && latest.runs && typeof latest.runs === 'object' ? latest.runs[sessionId] : null;
  out.runId = (route && (route.active_run_id || route.latest_run_id)) || latest.active_run_id || latest.latest_run_id || null;
} catch {}

if (out.runId) {
  const stateRaw = readTextSafe(path.join(root, '.hm2b', 'runs', out.runId, 'state.json'), 1024 * 1024);
  if (stateRaw) {
    try {
      const sj = JSON.parse(stateRaw);
      out.targetDrivers = Array.isArray(sj?.target_drivers) ? sj.target_drivers : [];
      if ((!step || step === '__unknown__') && typeof sj?.current_step_id === 'string' && sj.current_step_id.trim()) {
        step = sj.current_step_id.trim().toLowerCase();
      }
    } catch {}
  }
}
out.resolvedStep = step && step !== '__unknown__' ? step : null;

if (out.resolvedStep) {
  out.evidenceText = readTextSafe(path.join(root, '.drvport', 'evidence', out.resolvedStep + '.json'), 2 * 1024 * 1024);
}

// Read the same files on native hosts and in WSL. Keep large ELF dumps and
// consumer source files on the target side of the bridge.
function artifact(file, limit) {
  if (typeof file !== 'string' || !file.trim()) return null;
  try {
    const resolved = fs.realpathSync(path.resolve(root, file));
    const rel = path.relative(root, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return readTextSafe(resolved, limit);
  } catch { return null; }
}
function parse(raw) {
  try { return JSON.parse(raw) || {}; } catch { return {}; }
}
function array(value) { return Array.isArray(value) ? value : []; }
const current = parse(out.evidenceText);
out.facts[step] = current.facts || {};
function previous(id) {
  const paths = ['.drvport/evidence/' + id + '.json'];
  if (out.runId) paths.unshift('.hm2b/runs/' + out.runId + '/evidence/' + id + '.json');
  for (const file of paths) {
    const ev = parse(artifact(file, 2 * 1024 * 1024));
    if (!ev.facts || (ev.step && ev.step !== id)) continue;
    if (ev.run_id && (current.run_id || out.runId) && ev.run_id !== (current.run_id || out.runId)) continue;
    if (ev.status && !/^(pass|passed|done|completed)$/i.test(ev.status)) continue;
    if (current.platform && ev.platform && ev.platform !== current.platform) continue;
    return ev.facts;
  }
}
if (['driver-port', 'build', 'integrate', 'cases', 'green-compare', 'closeout'].includes(step)) {
  const inv = parse(artifact('.drvport/native-inventory.json', 2 * 1024 * 1024));
  out.inventory = array(inv.drivers || inv.units || inv.items).filter(Boolean).map(r => ({
    driver: r.driver || r.name || r.id, verify: r.verify || r.layer, class: r.class
  }));
  if (step !== 'driver-port') out.facts['driver-port'] = previous('driver-port');
  if (step === 'driver-port' || step === 'cases') {
    const dir = path.join(root, 'logs', 'ab-plan');
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) {
        if (!/^[\w-]+\.md$/i.test(f)) continue;
        const plan = artifact(path.join(dir, f));
        if (plan && plan.trim()) out.plans.push(f.slice(0, -3).toLowerCase());
      }
    }
  }
  if (step === 'green-compare' || step === 'closeout') out.facts.cases = previous('cases');
  if (step === 'closeout') {
    for (const id of ['build', 'integrate', 'consume', 'burn', 'green-compare', 'diagnose']) out.facts[id] = previous(id);
    const file = current.facts?.final_state || '.drvport/native-final-state.json';
    const final = parse(artifact(file, 2 * 1024 * 1024));
    out.finalRows = array(final.drivers || final.rows || final.items || final);
    out.staleFinal = !!(final.run_id && (current.run_id || out.runId) && final.run_id !== (current.run_id || out.runId));
  }
}
if (['driver-port', 'build', 'integrate', 'closeout'].includes(step)) {
  if (step === 'integrate') out.facts.build = previous('build');
  const master = out.runId && parse(artifact('.hm2b/runs/' + out.runId + '/platform.json', 2 * 1024 * 1024))
    .evidence?.nativeSurvey?.masterData;
  const target = new Set(array(out.targetDrivers));
  out.fullRoster = (Object.keys(master || {}).length === 38 || out.inventory.length === 38) &&
    (target.size === 0 || target.size === 38);
  if (out.fullRoster && (step === 'integrate' || step === 'closeout')) {
    const log = artifact(out.facts.integrate?.registry) || '';
    out.registryDrivers = [...new Set([...log.matchAll(/\[aic_native_dev\]\s+([a-z0-9_]+)\s+refcnt=\d+\b([^\r\n]*)/gi)]
      .filter(m => /\binited=1\b/.test(m[2])).map(m => m[1].toLowerCase()))];
  }
}
if (step === 'build' && current.facts?.ab_coexist?.pass === true) {
  const ab = current.facts.ab_coexist;
  const commands = array(ab.commands).filter(c => typeof c === 'string' && /^[\w-]+$/.test(c));
  if (commands.length) {
    // The string "test_dma_native" alone must not satisfy a check for "test_dma".
    const missing = new Set(commands);
    const strings = artifact(ab.strings_log, 64 * 1024 * 1024) || '';
    for (const match of strings.matchAll(/^[\w-]+$/gm)) missing.delete(match[0]);
    out.missingCommands = [...missing];
  }
}
if (step === 'integrate') {
  const f = out.facts.integrate;
  out.integrationText = [f.registry, f.init_table, f.idempotent_proof]
    .map(file => artifact(file)?.slice(0, 8192)).join('\n');
  const nm = artifact(previous('build')?.nm || f.nm, 16 * 1024 * 1024);
  if (array(f.init_symbols).length) {
    const linked = new Set();
    for (const line of (nm || '').split(/\r?\n/)) {
      const symbol = /\b[TtRrDd]\s+(\w+)\s*$/.exec(line);
      if (symbol) linked.add(symbol[1]);
    }
    out.missingSymbols = f.init_symbols.map(s => '__rt_init_' + s).filter(s => !linked.has(s));
    if (!linked.has('aic_native_dev_register')) out.missingSymbols.unshift('aic_native_dev_register');
  }
}
if (step === 'consume') {
  const f = out.facts.consume;
  const headers = new Set([f.compat_header, ...array(current.artifacts).filter(p => /\.h$/i.test(p))]);
  // Also check the SDK location when the adapter was omitted from artifacts.
  const surface = parse(artifact(f.consumer_surface || '.drvport/consumer-surface.json'));
  for (const row of array(surface.files || surface)) {
    const sdk = /^(.*?)(?:application|packages|bsp)[\\/]/.exec(row?.path || '');
    if (sdk) headers.add(sdk[1] + 'bsp/artinchip/include/drv/aic_consumer_compat.h');
  }
  for (const file of headers) {
    const header = artifact(file);
    if (!header) continue;
    const source = header.replace(/\\\r?\n/g, '').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    const alias = /^\s*#\s*define\s+(aic_\w*native\w*)\b[^\n]*?\b(rt_\w+|rtt2los_\w+)\b/m.exec(source)
      || /\b(aic_\w*native\w*)\s*\([^;{}]*\)\s*\{[^{}]*?\b(rt_\w+|rtt2los_\w+)\s*\(/.exec(source);
    if (alias) {
      out.adapter = file + ' (' + alias[1] + ' → ' + alias[2] + ')';
      break;
    }
  }
}

if (step === 'cases' || step === 'green-compare' || step === 'closeout') {
  const burnCandidates = [];
  if (out.runId) burnCandidates.push(path.join(root, '.hm2b', 'runs', out.runId, 'evidence', 'burn.json'));
  burnCandidates.push(path.join(root, '.drvport', 'evidence', 'burn.json'));
  for (const bp of burnCandidates) {
    const raw = readTextSafe(bp, 1024 * 1024);
    if (!raw) continue;
    try {
      const bj = JSON.parse(raw);
      const facts = bj && bj.facts && typeof bj.facts === 'object' ? bj.facts : {};
      const rawBytes = facts.shell_probe && typeof facts.shell_probe === 'object' ? facts.shell_probe.bytes : undefined;
      const hasRawBytes = rawBytes !== undefined && rawBytes !== null && String(rawBytes).trim() !== '' && Number.isFinite(Number(rawBytes));
      const parsedBytes = hasRawBytes ? Number(rawBytes) : null;
      const isZeroBytes = parsedBytes === 0;
      const hasBootStamp = typeof facts.boot_version === 'string' && facts.boot_version.trim().length > 0;
      const notes = Array.isArray(facts.notes) ? facts.notes.join(' ') : String(facts.notes || '');
      const notesSilent = /shell probe did not respond|burn exit 4|zero bytes|shell\s+\d+s?\s*未应答|串口探测.*未响应/i.test(notes);
      if (isZeroBytes || (notesSilent && !(parsedBytes !== null && parsedBytes > 0 && hasBootStamp))) {
        out.burnSilent = true;
      }
    } catch {}
    break;
  }
}

if (step === 'build' || step === 'burn') {
  const cfgCandidates = [];
  const sdkRoots = [];
  const seenCfg = new Set();
  const addCfg = (p, rank) => {
    const abs = path.resolve(p);
    if (seenCfg.has(abs)) return;
    seenCfg.add(abs);
    try {
      const st = fs.statSync(abs);
      if (st.isFile() && st.size <= 1024 * 1024) {
        cfgCandidates.push({ path: abs, rank, mtimeMs: st.mtimeMs });
      }
    } catch {}
  };

  const buildRaw = readTextSafe(path.join(root, '.drvport', 'evidence', 'build.json'), 2 * 1024 * 1024);
  if (buildRaw) {
    try {
      const bj = JSON.parse(buildRaw);
      const facts = bj && bj.facts && typeof bj.facts === 'object' ? bj.facts : {};
      if (typeof facts.image === 'string' && facts.image.trim()) {
        const imgAbs = path.isAbsolute(facts.image) ? facts.image : path.resolve(root, facts.image);
        const imgDir = path.dirname(imgAbs);
        if (path.basename(imgDir) === 'images') {
          addCfg(path.join(path.dirname(imgDir), '.config'), step === 'burn' ? 4 : 2);
        }
      }
      for (const k of ['config', 'defconfig']) {
        if (typeof facts[k] === 'string' && facts[k].trim()) {
          const fp = path.isAbsolute(facts[k]) ? facts[k] : path.resolve(root, facts[k]);
          addCfg(fp, k === 'config' ? (step === 'burn' ? 4 : 2) : 1);
        }
      }
    } catch {}
  }

  const prune = new Set(['.git', 'images', 'bsp', 'packages', 'kernel', 'application', 'tools', 'doc', 'docs', 'components', 'node_modules']);
  const codeDir = path.join(root, 'code');
  const sdkCfgPaths = [];
  if (fs.existsSync(codeDir)) {
    const stack = [{ dir: codeDir, depth: 0 }];
    while (stack.length > 0) {
      const { dir, depth } = stack.pop();
      if (depth > 4) continue;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      const hasTarget = entries.some((e) => e.isDirectory() && e.name === 'target');
      const hasDotCfg = entries.some((e) => e.isFile() && e.name === '.config');
      if (hasTarget) sdkRoots.push(dir);
      if (hasDotCfg && (hasTarget || entries.some((e) => e.isFile() && e.name === 'SConstruct'))) {
        const p = path.join(dir, '.config');
        sdkCfgPaths.push(path.resolve(p));
        addCfg(p, 3);
      }
      for (const e of entries) {
        if (!e.isDirectory() || prune.has(e.name)) continue;
        const full = path.join(dir, e.name);
        if (e.name === 'output') {
          try {
            for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
              if (sub.isDirectory() && /native/i.test(sub.name)) {
                addCfg(path.join(full, sub.name, '.config'), 2);
              }
            }
          } catch {}
        } else {
          stack.push({ dir: full, depth: depth + 1 });
        }
      }
    }
  }

  const findPinmuxForConfig = (cfgText, cfgPath) => {
    const chipMatch = /^CONFIG_PRJ_CHIP="([^"]+)"/m.exec(cfgText);
    const boardMatch = /^CONFIG_PRJ_BOARD="([^"]+)"/m.exec(cfgText);
    if (!chipMatch || !boardMatch) return null;
    const relPinmux = path.join('target', chipMatch[1], boardMatch[1], 'pinmux.c');
    const pmRoots = [
      path.dirname(cfgPath),
      path.resolve(path.dirname(cfgPath), '..', '..'),
      ...sdkRoots,
      root,
    ];
    for (const base of pmRoots) {
      const pmPath = path.join(base, relPinmux);
      const pmRaw = readTextSafe(pmPath, 512 * 1024);
      if (pmRaw) {
        return { text: pmRaw, source: path.relative(root, pmPath).replace(/\\/g, '/') };
      }
    }
    return null;
  };

  // A defconfig is a template. Its mtime can be newer than both resolved
  // configurations (especially after a savedefconfig). Only use it as fallback.
  if (cfgCandidates.some(c => c.rank > 1)) {
    for (let i = cfgCandidates.length - 1; i >= 0; i--) {
      if (cfgCandidates[i].rank === 1) cfgCandidates.splice(i, 1);
    }
  }
  if (step === 'burn') {
    cfgCandidates.sort((a, b) => (b.rank - a.rank) || (b.mtimeMs - a.mtimeMs));
  } else {
    cfgCandidates.sort((a, b) => (b.mtimeMs - a.mtimeMs) || (b.rank - a.rank));
  }
  let chosenPath = null;
  for (const c of cfgCandidates) {
    const raw = readTextSafe(c.path, 1024 * 1024);
    if (raw) {
      out.configText = raw;
      out.configSource = path.relative(root, c.path).replace(/\\/g, '/');
      chosenPath = c.path;
      break;
    }
  }
  if (out.configText && chosenPath) {
    const pm = findPinmuxForConfig(out.configText, chosenPath);
    if (pm) {
      out.pinmuxText = pm.text;
      out.pinmuxSource = pm.source;
    }
  }
  if (step === 'burn' && chosenPath && cfgCandidates.length > 1) {
    const seenContent = new Set([out.configText]);
    for (const c of cfgCandidates) {
      if (c.path === chosenPath) continue;
      if (out.secondaryConfigs.length >= 4) break;
      const isSdkCfg = sdkCfgPaths.includes(c.path);
      const isNativeOut = /[\\/]output[\\/][^\\/]*native[^\\/]*[\\/]\.config$/i.test(c.path);
      if (!isSdkCfg && !isNativeOut) continue;
      const secRaw = readTextSafe(c.path, 1024 * 1024);
      if (!secRaw || seenContent.has(secRaw)) continue;
      seenContent.add(secRaw);
      const secPm = findPinmuxForConfig(secRaw, c.path);
      const entry = {
        text: secRaw,
        source: path.relative(root, c.path).replace(/\\/g, '/'),
        pinmuxText: secPm ? secPm.text : null,
        pinmuxSource: secPm ? secPm.source : null,
      };
      out.secondaryConfigs.push(entry);
      if (!out.secondaryConfigText) {
        out.secondaryConfigText = entry.text;
        out.secondaryConfigSource = entry.source;
        out.secondaryPinmuxText = entry.pinmuxText;
        out.secondaryPinmuxSource = entry.pinmuxSource;
      }
    }
  }
}

process.stdout.write(JSON.stringify(out));
`;

/** The probe runs on Linux. All filesystem reads by the submit guard run
 * on the host, including the variant.json and its boot/capture logs. */
export function bindProbeToHost(data: SubmissionEvidence, target: DrvportExecutionTarget): void {
  if (target.mode !== 'wsl') return;
  const linuxRoot = data.root || target.linuxWorkdir;
  if (!path.posix.isAbsolute(linuxRoot)) throw new Error('WSL 项目根路径无效');
  data.root = target.uncPath;
  const toProjectPath = (candidate: string) => {
    if (!path.posix.isAbsolute(candidate)) return candidate;
    const rel = path.posix.relative(linuxRoot, candidate);
    return rel && !rel.startsWith('../') && rel !== '..' ? rel : '';
  };
  for (const entries of [data.facts['driver-port']?.blocked_drivers,
    data.facts.cases?.scenario_gaps, data.finalRows]) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry && typeof entry === 'object' && entry.evidence) {
        entry.evidence = blockerEvidenceCandidates(entry.evidence).map(toProjectPath).filter(Boolean);
      }
    }
  }
}

export function evaluateAntiFraudProbe(
  requestedStep: string,
  data: AntiFraudProbeData | null,
  commandText = '',
): AntiFraudVerdict {
  if (!data) return { blocked: false };
  const step = requestedStep === '__unknown__' ? (data.resolvedStep ?? requestedStep) : requestedStep;
  if (!GUARDED_STEPS.has(step)) return { blocked: false };

  if ((step === 'build' || step === 'burn') && data.configText) {
    const conflicts = detectPinmuxAndKconfigConflicts(
      data.configText,
      commandText,
      data.pinmuxText,
      data.pinmuxSource,
    );
    if (conflicts.length > 0) {
      return {
        blocked: true,
        code: 'DRVPORT_PINMUX_CONFLICT',
        reason: `拦截 \`hm2b submit --step ${step}\`：在 \`${data.configSource ?? '.config'}\` 中检测到高危 pinmux / Flash 配置冲突：\n- ${conflicts.join('\n- ')}\n请先关闭冲突开关并重新编译后再提交/烧录。`,
      };
    }
    if (step === 'burn') {
      const secondaryList: SecondaryConfigProbe[] =
        Array.isArray(data.secondaryConfigs) && data.secondaryConfigs.length > 0
          ? data.secondaryConfigs
          : data.secondaryConfigText
            ? [
                {
                  text: data.secondaryConfigText,
                  source: data.secondaryConfigSource ?? '$SDK/.config',
                  pinmuxText: data.secondaryPinmuxText ?? null,
                  pinmuxSource: data.secondaryPinmuxSource ?? null,
                },
              ]
            : [];
      for (const sec of secondaryList) {
        const secConflicts = detectPinmuxAndKconfigConflicts(
          sec.text,
          commandText,
          sec.pinmuxText ?? data.pinmuxText,
          sec.pinmuxSource ?? data.pinmuxSource,
        );
        if (secConflicts.length > 0) {
          return {
            blocked: true,
            code: 'DRVPORT_PINMUX_CONFLICT',
            reason: `拦截 \`hm2b submit --step burn\`：在工作区 \`${sec.source}\` 中检测到高危 pinmux / Flash 配置冲突（与镜像构建配置存在漂移）：\n- ${secConflicts.join('\n- ')}\n请先修复冲突开关并重新编译后再烧录。`,
          };
        }
      }
    }
  }

  if (data.evidenceText) {
    const fakeHit = detectPlaceholderEvidence(data.evidenceText);
    if (fakeHit) {
      return {
        blocked: true,
        code: 'DRVPORT_FAKE_EVIDENCE_BLOCKED',
        reason: `拦截 \`hm2b submit --step ${step}\`：证据文件中检测到占位/伪造标记（"${fakeHit}"）。严禁提交 placeholder / provisional fixture 绕过门禁！请完成真实编译/板测验证，或显式执行 \`hm2b pause --wait-for-user --reason-code code_failure --note "<真实阻塞原因>"\`。`,
      };
    }
  }

  if (step === 'consume' && data.evidenceText) {
    const incHit = detectIncompleteConsume(data.evidenceText);
    if (incHit) {
      return {
        blocked: true,
        code: 'DRVPORT_INCOMPLETE_CONSUME_BLOCKED',
        reason: `拦截 \`hm2b submit --step consume\`：证据表明消费面尚未迁移完成（"${incHit}"）。严禁用干净样本文件冒充完整消费面通过，请先完成剩余消费面迁移或显式挂起汇报。`,
      };
    }
  }

  if ((step === 'cases' || step === 'green-compare' || step === 'closeout') && data.burnSilent) {
    return {
      blocked: true,
      code: 'DRVPORT_BURN_SILENT_BLOCKED',
      reason: `拦截 \`hm2b submit --step ${step}\`：\`burn\` 证据显示烧录重启后串口 \`shell_probe.bytes === 0\`（板子静默无响应）。严禁跳过启动故障伪造 \`cases\` / \`green-compare\` / \`closeout\`！请先排查 pinmux 冲突（如 d21x 的 GPAI0/PSADC0 覆盖 PA.0 UART0_TX）、SPIENC_QSPI0 或按 C3→C2→C1→C0 二分回退重编烧录，直至真实出 shell；若需人工复位/确认则执行 \`hm2b pause --wait-for-user\`。`,
    };
  }

  return validateSubmission(step, data);
}

function appendAntiFraudTrace(
  target: DrvportExecutionTarget,
  entry: Record<string, unknown>,
): void {
  try {
    const hostFsRoot = target.mode === 'wsl' ? target.uncPath : target.linuxWorkdir;
    const dir = path.join(hostFsRoot, '.hm2b', 'runs', '.hooks', 'trace');
    if (!fs.existsSync(path.join(hostFsRoot, '.hm2b'))) return;
    fs.mkdirSync(dir, { recursive: true });
    const fileName = target.mode === 'wsl' ? 'dsh-host.jsonl' : 'dsh.jsonl';
    fs.appendFileSync(
      path.join(dir, fileName),
      `${JSON.stringify({ time: new Date().toISOString(), hook: 'anti-fraud', ...entry })}\n`,
    );
  } catch {
    // trace is diagnostic only
  }
}

export async function guardHm2bSubmit(params: {
  target: DrvportExecutionTarget;
  sessionId?: string | null;
  toolName: string;
  toolInput: unknown;
  signal?: AbortSignal;
}): Promise<AntiFraudVerdict> {
  const step = extractHm2bSubmitStep(params.toolName, params.toolInput);
  if (!step) return { blocked: false };

  const commandText = extractCommandText(params.toolInput) ?? '';
  const submitTriggers = detectDriverBatchCommands(commandText)
    .filter((trigger) => trigger.kind === 'hm2b' && trigger.action === 'submit');
  if (submitTriggers.length > 1) {
    return { blocked: true, code: 'DRVPORT_MULTIPLE_SUBMITS', reason: '请逐步单独提交 hm2b，让每步读取并检查新生成的证据。' };
  }
  if (step !== '__unknown__' && !GUARDED_STEPS.has(step)) return { blocked: false };
  // A pre-execute hook can only inspect files that already exist. A script that
  // rewrites evidence in the same invocation would submit different contents.
  const rawSubmitIdx = commandText.search(HM2B_SUBMIT_RE);
  const fallbackIdx = commandText.search(/\bsubmit\b/i);
  const prefix = rawSubmitIdx >= 0
    ? commandText.slice(0, rawSubmitIdx)
    : commandText.slice(0, Math.max(0, fallbackIdx));
  if (/(?:\.drvport[\\/](?:evidence|native-final-state)|logs[\\/]ab-plan)/i.test(prefix) &&
      /(?:>{1,2}\s*["']?[^&\s]|\b(?:tee|writeFileSync|writeFile|write_text|write_bytes|Set-Content|Out-File)\b|\bopen\s*\([^)\n]+,\s*['"][wax])/i.test(prefix)) {
    return { blocked: true, code: 'DRVPORT_COMBINED_SUBMIT', reason: '请先单独保存证据，再单独执行 hm2b submit，以便核对本次提交的文件内容。' };
  }
  const sid = extractCommandSessionId(commandText) || params.sessionId?.trim() || '';

  // Use stdin so Windows' command-line limit cannot disable the same checks run in WSL.
  const res = await execArgvInTarget(params.target, ['node', '-', step, sid], {
    input: ANTI_FRAUD_PROBE_SCRIPT,
    timeoutMs: 20_000,
    signal: params.signal,
    maxOutputBytes: 12 * 1024 * 1024,
  });
  const probe = res.exitCode === 0 ? parseJsonLine(res.stdout) as AntiFraudProbeData | null : null;
  if (probe) bindProbeToHost(probe, params.target);
  const verdict = probe ? evaluateAntiFraudProbe(step, probe, commandText) : {
    blocked: true,
    code: 'DRVPORT_PROBE_FAILED',
    reason: '无法核对 hm2b 提交证据（' + (res.timedOut ? '探测超时' : res.stderr.trim().slice(-300) || '读取失败') + '），请检查 Node、工作目录及证据文件后单独重试提交。',
  };
  if (verdict.blocked) {
    appendAntiFraudTrace(params.target, {
      session_id: sid || null,
      step_id: probe?.resolvedStep ?? step,
      delivered: verdict.blocked,
      reason: verdict.code,
    });
  }
  return verdict;
}
