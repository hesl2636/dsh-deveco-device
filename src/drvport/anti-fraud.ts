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

export interface AntiFraudVerdict {
  blocked: boolean;
  code?: string;
  reason?: string;
}

const SHELL_SUBMIT_TOOL_RE = /^(?:oh_wsl_exec|bash|shell|exec|command|run_command|terminal|powershell|pwsh|sh|cmd|zsh)$/i;
const HM2B_SUBMIT_RE = /\bhm2b(?:\.js)?\s+submit\b/i;
const STEP_FLAG_RE = /--step(?:=|\s+)["'`]?([a-z0-9_-]+)["'`]?/i;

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
const AIBURN_RESTART_COOLDOWN_MS = 5 * 60 * 1000;
const lastAiBurnRestartBySession = new Map<string, number>();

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

function stripShellComments(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\' && inDouble && i + 1 < line.length) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Prevent agents from repeatedly killing/restarting AiBurn directly in a tight loop.
 * Never blocks `d211-flash-auto.sh` itself (which handles its own ini reload flow),
 * while still catching compound commands that combine `d211-flash-auto.sh` with a
 * separate direct `restart_aiburn.ps1` / `Stop-Process AiBurn` / `taskkill AiBurn`.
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
  if (/\bDEVECO_ALLOW_AIBURN_RESTART=1\b/.test(cmd)) return { blocked: false };

  const segments = cmd
    .split(/\r?\n/)
    .map(stripShellComments)
    .flatMap((line) => line.split(/&&|\|\||[;|]/));
  const hasDirectRestart = segments.some((seg) => {
    const trimmed = seg.trim();
    if (!trimmed) return false;
    if (/^\s*(?:(?:env\s+\S+\s+)*(?:bash|sh)\s+)?(?:\S*\/)?d211-flash-auto\.sh\b/i.test(trimmed)) {
      return false;
    }
    return AIBURN_DIRECT_RESTART_RE.test(trimmed);
  });
  if (!hasDirectRestart) return { blocked: false };

  const key = sessionId?.trim() || '__global__';
  const prev = lastAiBurnRestartBySession.get(key);
  if (prev !== undefined && nowMs - prev < AIBURN_RESTART_COOLDOWN_MS) {
    const elapsedSec = Math.round((nowMs - prev) / 1000);
    return {
      blocked: true,
      code: 'DRVPORT_AIBURN_RESTART_SPAM',
      reason: `拦截重复重启 AiBurn 指令（距上次仅 ${elapsedSec}s，冷却期 300s）：请勿反复强杀/重启 AiBurn。若镜像路径已在 AiBurn 加载请直接用 \`d211-flash-auto.sh <img...> --skip-reload\`，若板子已在 BROM 加 \`--no-serial\`，烧完请重拉 \`serialhub\`；确需再次手动重启请前置 \`DEVECO_ALLOW_AIBURN_RESTART=1\`。`,
    };
  }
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
  const cdRe = /(?:^|&&|;|\r?\n)\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s"'`;|&]+))\s*(?=&&|;|\r?\n)/g;
  let last: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = cdRe.exec(prefix)) !== null) {
    const dir = (m[1] || m[2] || m[3] || '').trim();
    if (!dir || dir === '-' || dir.includes('$')) continue;
    last = dir;
  }
  return last;
}

export function extractHm2bSubmitStep(toolName: string, toolInput: unknown): string | null {
  if (!SHELL_SUBMIT_TOOL_RE.test(toolName.trim())) return null;
  const cmd = extractCommandText(toolInput);
  if (!cmd || !HM2B_SUBMIT_RE.test(cmd)) return null;
  const m = STEP_FLAG_RE.exec(cmd);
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

interface AntiFraudProbeData {
  runId: string | null;
  resolvedStep: string | null;
  evidenceText: string | null;
  burnText: string | null;
  burnSilent: boolean;
  finalState: {
    total: number;
    passCount: number;
    boardPassCount: number;
    envLimitedCount: number;
    skipCount: number;
    nonPlannedSkipCount: number;
  } | null;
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
let step = process.argv[1] || '';
const sessionId = process.argv[2] || '';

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
  runId: null,
  resolvedStep: null,
  evidenceText: null,
  burnText: null,
  burnSilent: false,
  finalState: null,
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

if ((!step || step === '__unknown__') && out.runId) {
  const stateRaw = readTextSafe(path.join(root, '.hm2b', 'runs', out.runId, 'state.json'), 1024 * 1024);
  if (stateRaw) {
    try {
      const sj = JSON.parse(stateRaw);
      if (sj && typeof sj.current_step_id === 'string' && sj.current_step_id.trim()) {
        step = sj.current_step_id.trim().toLowerCase();
      }
    } catch {}
  }
}
out.resolvedStep = step && step !== '__unknown__' ? step : null;

if (out.resolvedStep) {
  out.evidenceText = readTextSafe(path.join(root, '.drvport', 'evidence', out.resolvedStep + '.json'), 2 * 1024 * 1024);
}

if (step === 'cases' || step === 'green-compare' || step === 'closeout') {
  const burnCandidates = [];
  if (out.runId) burnCandidates.push(path.join(root, '.hm2b', 'runs', out.runId, 'evidence', 'burn.json'));
  burnCandidates.push(path.join(root, '.drvport', 'evidence', 'burn.json'));
  for (const bp of burnCandidates) {
    const raw = readTextSafe(bp, 1024 * 1024);
    if (!raw) continue;
    out.burnText = raw;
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

if (step === 'closeout') {
  const fsRaw = readTextSafe(path.join(root, '.drvport', 'native-final-state.json'), 1024 * 1024);
  if (fsRaw) {
    try {
      const fj = JSON.parse(fsRaw);
      const rows = Array.isArray(fj && fj.drivers) ? fj.drivers : Array.isArray(fj) ? fj : [];
      if (rows.length > 0) {
        let passCount = 0;
        let boardPassCount = 0;
        let skipCount = 0;
        let nonPlannedSkipCount = 0;
        let envLimitedCount = 0;
        for (const r of rows) {
          const v = String((r && r.verdict) || '').trim().toUpperCase();
          const b = String((r && r.status_basis) || '').trim();
          const reason = String((r && r.reason) || '').trim();
          const purity = String((r && r.purity) || '').trim().toUpperCase();
          if (v === 'PASS') {
            passCount += 1;
            if (b === 'board_ab_pass') boardPassCount += 1;
          }
          if (v === 'SKIP') {
            skipCount += 1;
            if (b === 'env_limited_recorded') envLimitedCount += 1;
            const isPlanned = /^\s*批次未到/.test(reason) || (purity === 'PENDING' && !reason);
            if (!isPlanned) nonPlannedSkipCount += 1;
          }
        }
        out.finalState = { total: rows.length, passCount, boardPassCount, envLimitedCount, skipCount, nonPlannedSkipCount };
      }
    } catch {}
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

function probeLocal(root: string, initialStep: string, sessionId: string): AntiFraudProbeData | null {
  try {
    let step = initialStep;
    const out: AntiFraudProbeData = {
      runId: null,
      resolvedStep: null,
      evidenceText: null,
      burnText: null,
      burnSilent: false,
      finalState: null,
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
    const readSafe = (p: string, maxBytes = 512 * 1024): string | null => {
      try {
        if (!fs.existsSync(p)) return null;
        const st = fs.statSync(p);
        if (!st.isFile() || st.size > maxBytes) return null;
        return fs.readFileSync(p, 'utf8');
      } catch {
        return null;
      }
    };
    const latestRaw = readSafe(path.join(root, '.hm2b', 'latest.json'));
    if (latestRaw) {
      const latest = JSON.parse(latestRaw) as Record<string, any>;
      const route = sessionId && latest.runs && typeof latest.runs === 'object' ? latest.runs[sessionId] : null;
      out.runId = (route && (route.active_run_id || route.latest_run_id)) || latest.active_run_id || latest.latest_run_id || null;
    }
    if ((!step || step === '__unknown__') && out.runId) {
      const stateRaw = readSafe(path.join(root, '.hm2b', 'runs', out.runId, 'state.json'), 1024 * 1024);
      if (stateRaw) {
        const sj = JSON.parse(stateRaw) as Record<string, any>;
        if (typeof sj?.current_step_id === 'string' && sj.current_step_id.trim()) {
          step = sj.current_step_id.trim().toLowerCase();
        }
      }
    }
    out.resolvedStep = step && step !== '__unknown__' ? step : null;
    if (out.resolvedStep) {
      out.evidenceText = readSafe(path.join(root, '.drvport', 'evidence', `${out.resolvedStep}.json`), 2 * 1024 * 1024);
    }
    if (step === 'cases' || step === 'green-compare' || step === 'closeout') {
      const cands = [
        ...(out.runId ? [path.join(root, '.hm2b', 'runs', out.runId, 'evidence', 'burn.json')] : []),
        path.join(root, '.drvport', 'evidence', 'burn.json'),
      ];
      for (const bp of cands) {
        const raw = readSafe(bp, 1024 * 1024);
        if (!raw) continue;
        out.burnText = raw;
        const bj = JSON.parse(raw) as Record<string, any>;
        const facts = bj?.facts && typeof bj.facts === 'object' ? bj.facts : {};
        const rawBytes = facts.shell_probe?.bytes;
        const hasRawBytes = rawBytes !== undefined && rawBytes !== null && String(rawBytes).trim() !== '' && Number.isFinite(Number(rawBytes));
        const parsedBytes = hasRawBytes ? Number(rawBytes) : null;
        const isZeroBytes = parsedBytes === 0;
        const hasBootStamp = typeof facts.boot_version === 'string' && facts.boot_version.trim().length > 0;
        const notes = Array.isArray(facts.notes) ? facts.notes.join(' ') : String(facts.notes || '');
        const notesSilent = /shell probe did not respond|burn exit 4|zero bytes|shell\s+\d+s?\s*未应答|串口探测.*未响应/i.test(notes);
        if (isZeroBytes || (notesSilent && !(parsedBytes !== null && parsedBytes > 0 && hasBootStamp))) {
          out.burnSilent = true;
        }
        break;
      }
    }
    if (step === 'closeout') {
      const fsRaw = readSafe(path.join(root, '.drvport', 'native-final-state.json'), 1024 * 1024);
      if (fsRaw) {
        const fj = JSON.parse(fsRaw) as Record<string, any>;
        const rows = Array.isArray(fj?.drivers) ? fj.drivers : Array.isArray(fj) ? fj : [];
        if (rows.length > 0) {
          let passCount = 0;
          let boardPassCount = 0;
          let skipCount = 0;
          let nonPlannedSkipCount = 0;
          let envLimitedCount = 0;
          for (const r of rows) {
            const v = String(r?.verdict ?? '').trim().toUpperCase();
            const b = String(r?.status_basis ?? '').trim();
            const reason = String(r?.reason ?? '').trim();
            const purity = String(r?.purity ?? '').trim().toUpperCase();
            if (v === 'PASS') {
              passCount += 1;
              if (b === 'board_ab_pass') boardPassCount += 1;
            }
            if (v === 'SKIP') {
              skipCount += 1;
              if (b === 'env_limited_recorded') envLimitedCount += 1;
              const isPlanned = /^\s*批次未到/.test(reason) || (purity === 'PENDING' && !reason);
              if (!isPlanned) nonPlannedSkipCount += 1;
            }
          }
          out.finalState = { total: rows.length, passCount, boardPassCount, envLimitedCount, skipCount, nonPlannedSkipCount };
        }
      }
    }
    if (step === 'build' || step === 'burn') {
      const cfgCandidates: Array<{ path: string; rank: number; mtimeMs: number }> = [];
      const sdkRoots: string[] = [];
      const seenCfg = new Set<string>();
      const addCfg = (p: string, rank: number): void => {
        const abs = path.resolve(p);
        if (seenCfg.has(abs)) return;
        seenCfg.add(abs);
        try {
          const st = fs.statSync(abs);
          if (st.isFile() && st.size <= 1024 * 1024) {
            cfgCandidates.push({ path: abs, rank, mtimeMs: st.mtimeMs });
          }
        } catch {
          // ignore
        }
      };

      const buildRaw = readSafe(path.join(root, '.drvport', 'evidence', 'build.json'), 2 * 1024 * 1024);
      if (buildRaw) {
        const bj = JSON.parse(buildRaw) as Record<string, any>;
        const facts = bj?.facts && typeof bj.facts === 'object' ? bj.facts : {};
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
      }

      const prune = new Set(['.git', 'images', 'bsp', 'packages', 'kernel', 'application', 'tools', 'doc', 'docs', 'components', 'node_modules']);
      const codeDir = path.join(root, 'code');
      const sdkCfgPaths: string[] = [];
      if (fs.existsSync(codeDir)) {
        const stack: Array<{ dir: string; depth: number }> = [{ dir: codeDir, depth: 0 }];
        while (stack.length > 0) {
          const { dir, depth } = stack.pop()!;
          if (depth > 4) continue;
          let entries: fs.Dirent[];
          try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
          } catch {
            continue;
          }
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
              } catch {
                // ignore
              }
            } else {
              stack.push({ dir: full, depth: depth + 1 });
            }
          }
        }
      }

      const findPinmuxForConfig = (cfgText: string, cfgPath: string): { text: string; source: string } | null => {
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
          const pmRaw = readSafe(pmPath, 512 * 1024);
          if (pmRaw) {
            return { text: pmRaw, source: path.relative(root, pmPath).replace(/\\/g, '/') };
          }
        }
        return null;
      };

      if (step === 'burn') {
        cfgCandidates.sort((a, b) => (b.rank - a.rank) || (b.mtimeMs - a.mtimeMs));
      } else {
        cfgCandidates.sort((a, b) => (b.mtimeMs - a.mtimeMs) || (b.rank - a.rank));
      }
      let chosenPath: string | null = null;
      for (const c of cfgCandidates) {
        const raw = readSafe(c.path, 1024 * 1024);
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
        const secondaryList: SecondaryConfigProbe[] = [];
        const seenContent = new Set<string>([out.configText ?? '']);
        for (const c of cfgCandidates) {
          if (c.path === chosenPath) continue;
          if (secondaryList.length >= 4) break;
          const isSdkCfg = sdkCfgPaths.includes(c.path);
          const isNativeOut = /[\\/]output[\\/][^\\/]*native[^\\/]*[\\/]\.config$/i.test(c.path);
          if (!isSdkCfg && !isNativeOut) continue;
          const secRaw = readSafe(c.path, 1024 * 1024);
          if (!secRaw || seenContent.has(secRaw)) continue;
          seenContent.add(secRaw);
          const secPm = findPinmuxForConfig(secRaw, c.path);
          const entry: SecondaryConfigProbe = {
            text: secRaw,
            source: path.relative(root, c.path).replace(/\\/g, '/'),
            pinmuxText: secPm ? secPm.text : null,
            pinmuxSource: secPm ? secPm.source : null,
          };
          secondaryList.push(entry);
          if (!out.secondaryConfigText) {
            out.secondaryConfigText = entry.text;
            out.secondaryConfigSource = entry.source;
            out.secondaryPinmuxText = entry.pinmuxText;
            out.secondaryPinmuxSource = entry.pinmuxSource;
          }
        }
        out.secondaryConfigs = secondaryList;
      }
    }
    return out;
  } catch {
    return null;
  }
}

export function evaluateAntiFraudProbe(
  requestedStep: string,
  data: AntiFraudProbeData | null,
  commandText = '',
): AntiFraudVerdict {
  if (!data) return { blocked: false };
  const step = requestedStep === '__unknown__' ? (data.resolvedStep ?? requestedStep) : requestedStep;
  const guardedSteps = new Set(['build', 'burn', 'integrate', 'consume', 'cases', 'green-compare', 'closeout']);
  if (!guardedSteps.has(step)) return { blocked: false };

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

  if (step === 'closeout' && data.finalState) {
    const { total, passCount, boardPassCount, envLimitedCount, nonPlannedSkipCount } = data.finalState;
    const isMassSkip =
      total >= 10 &&
      nonPlannedSkipCount >= Math.ceil(total * 0.5) &&
      (passCount === 0 || (nonPlannedSkipCount >= Math.ceil(total * 0.8) && boardPassCount === 0));
    if (isMassSkip) {
      return {
        blocked: true,
        code: 'DRVPORT_MASS_SKIP_BLOCKED',
        reason: `拦截 \`hm2b submit --step closeout\`：终态表存在 ${nonPlannedSkipCount}/${total} 款非计划态 SKIP（其中 env_limited_recorded=${envLimitedCount}，总 PASS=${passCount}，上板 PASS=${boardPassCount}），属于全局失败被批量跳过掩盖，严禁伪装为 23/23 completed！请排查启动/构建根因，或执行 \`hm2b pause --wait-for-user --reason-code code_failure\` 如实挂起。`,
      };
    }
  }

  return { blocked: false };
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

  const guardedSteps = new Set(['build', 'burn', 'integrate', 'consume', 'cases', 'green-compare', 'closeout', '__unknown__']);
  if (!guardedSteps.has(step)) return { blocked: false };

  const commandText = extractCommandText(params.toolInput) ?? '';
  const sid = extractCommandSessionId(commandText) || params.sessionId?.trim() || '';

  let probe: AntiFraudProbeData | null = null;
  let probeStatus = 'ok';
  if (params.target.mode === 'wsl') {
    const res = await execArgvInTarget(
      params.target,
      ['node', '-e', ANTI_FRAUD_PROBE_SCRIPT, step, sid],
      { timeoutMs: 20_000, signal: params.signal },
    );
    if (res.timedOut) {
      probeStatus = 'probe-timeout';
    } else if (res.exitCode !== 0) {
      probeStatus = `probe-exit-${res.exitCode}`;
    } else {
      probe = parseJsonLine(res.stdout) as AntiFraudProbeData | null;
      if (!probe) probeStatus = 'probe-bad-json';
    }
  } else {
    probe = probeLocal(params.target.linuxWorkdir, step, sid);
    if (!probe) probeStatus = 'probe-local-error';
  }

  const verdict = evaluateAntiFraudProbe(step, probe, commandText);
  if (verdict.blocked || probeStatus !== 'ok') {
    appendAntiFraudTrace(params.target, {
      session_id: sid || null,
      step_id: probe?.resolvedStep ?? step,
      delivered: verdict.blocked,
      reason: verdict.blocked ? verdict.code : probeStatus,
    });
  }
  return verdict;
}
