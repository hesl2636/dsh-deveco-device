// Shared helpers for driver-batch probe registrations, static probe audit,
// legacy CLI echo extraction and the hardware-blocker judgment.
//
// This module is installed next to plan.mjs/verify.mjs in the run directory and
// must stay dependency-free apart from node builtins and common.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { check } from './common.mjs';

// ---------------------------------------------------------------------------
// Command safety grammar (docs D21X-38-CONTINUATION §4.1)
// ---------------------------------------------------------------------------

export const COMMAND_RE = /^[A-Za-z0-9_][A-Za-z0-9_.:\/#+=,-]*(?: [A-Za-z0-9_.:\/#+=,@-]+)*$/;
export const COMMAND_MAX = 256;
export const PROBE_NAME_RE = /^[a-z][a-z0-9_]*$/;
export const SCENARIO_RE = /^[a-z][a-z0-9_-]*$/;
export const PROTOCOLS = ['dsh', 'legacy'];
export const EXTRA_SCENARIOS = ['boundary', 'timeout', 'repeat'];

// Shared generation contract appended to every default T1 measurement text
// (review P0-3: completion events must be observed, not API-call counts).
export const PROBE_EVENT_CONTRACT = '两侧使用相同输入与同语义硬件状态；out->events 必须是实际观测到的真实完成事件（硬件完成/中断/状态事件）计数，禁止用 API 调用成功次数、返回值或本地累加器代替；out->readback 必须是同语义实测值，不得是调用状态码、常量或寄存器基址。须验证：无事件（DSH_EVENT 为 0 或缺失）→失败；两侧事件数不同→L3 FAIL；回读错误（DSH_FAIL 或 L2 快照不一致）→L2 FAIL；真实成功且两侧 readback 与 events 均一致→PASS';

export function commandToken(command) {
  return typeof command === 'string' ? command.trim().split(/\s+/)[0] : '';
}

/** Validate one FinSH command against the strict allow-list grammar. */
export function validateCommand(command) {
  if (typeof command !== 'string' || !command.length) return { ok: false, reason: '命令必须是非空字符串', token: '' };
  if (command.length > COMMAND_MAX) return { ok: false, reason: '命令超过 ' + COMMAND_MAX + ' 字符', token: '' };
  if (!COMMAND_RE.test(command)) {
    return { ok: false, reason: '命令含不允许的字符或空白（禁止引号、;|&$`<>() 与换行）', token: '' };
  }
  return { ok: true, token: commandToken(command) };
}

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Explicit registrations: normalization + validation
// ---------------------------------------------------------------------------

function asString(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * Count capturing groups by compiling the pattern with an empty alternative.
 * Throws on an invalid pattern, which callers turn into a registration issue.
 */
export function countCaptureGroups(pattern) {
  const m = new RegExp('(?:' + pattern + ')|').exec('');
  return m ? m.length - 1 : -1;
}

function compileAuxRegexes(raw, field) {
  const out = [];
  const list = raw[field];
  if (list === undefined) return { ok: true, list: out };
  const values = Array.isArray(list) ? list : [list];
  for (const value of values) {
    if (typeof value !== 'string' || !value.length || value.length > 512) {
      return { ok: false, reason: field + ' 必须是长度 1..512 的正则字符串数组' };
    }
    try { new RegExp(value); } catch (e) { return { ok: false, reason: field + ' 正则无法编译: ' + e.message }; }
    out.push(value);
  }
  return { ok: true, list: out };
}

function validateLegacyRegex(pattern, field, issues, options = {}) {
  const { event = false, eventMode = 'auto' } = options;
  if (typeof pattern !== 'string' || !pattern.length) {
    issues.push('legacy 缺 ' + field + ' 正则');
    return false;
  }
  if (pattern.length > 512) {
    issues.push(field + ' 正则超过 512 字符');
    return false;
  }
  try {
    new RegExp(pattern, 'gm');
    const groups = countCaptureGroups(pattern);
    if (event) {
      // Event regexes default to "auto": one capture group = integer capture,
      // no capture group = count how many times the event pattern matches.
      if (eventMode === 'capture' && groups !== 1) {
        issues.push(field + ' 在 event_mode=capture 时必须恰好包含 1 个捕获组（当前 ' + groups + '）');
        return false;
      }
      if (groups > 1) {
        issues.push(field + ' 事件正则最多包含 1 个捕获组（当前 ' + groups + '）；无捕获组时按匹配次数计数');
        return false;
      }
    } else if (groups !== 1) {
      issues.push(field + ' 正则必须恰好包含 1 个捕获组（当前 ' + groups + '）');
      return false;
    }
  } catch (e) {
    issues.push(field + ' 正则无法编译: ' + e.message);
    return false;
  }
  return true;
}

/**
 * Validate raw probe entries for one driver. Invalid entries are reported in
 * `issues` and excluded from `probes`, so a bad command is never sent to a board.
 *
 * Accepted fields: name, scenario, a_cmd/b_cmd (alias a/b), protocol,
 * measure, a_readback/b_readback/a_event/b_event (legacy), a_callback/b_callback
 * (alias a_fn/b_fn or callbacks:{a,b}), ignore_patterns/l1_ignore,
 * volatile_patterns/l1_volatile.
 */
export function normalizeProbeEntries(driver, rawEntries, options = {}) {
  const probes = [];
  const issues = [];
  const seen = new Set();
  const defaultMeasure = options.defaultMeasure ??
    '只读设备状态，读回稳定实测字段，观测一次真实完成事件；' + PROBE_EVENT_CONTRACT;
  const list = Array.isArray(rawEntries) ? rawEntries : [];
  if (!Array.isArray(rawEntries)) {
    issues.push('registration: ' + driver + ' 的 probes 不是数组');
    return { probes, issues };
  }
  list.forEach((raw, index) => {
    const label = 'registration: ' + driver + ' 第 ' + (index + 1) + ' 条探针';
    const local = [];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      issues.push(label + ' 不是对象');
      return;
    }
    const name = asString(raw.name).trim();
    const scenario = asString(raw.scenario).trim();
    if (!PROBE_NAME_RE.test(name) || name.length > 64) {
      local.push('name 必须匹配 ^[a-z][a-z0-9_]*$ 且不超过 64 字符（当前 ' + JSON.stringify(raw.name ?? null) + '）');
    } else if (seen.has(name)) {
      local.push('name 重复：' + name);
    }
    if (!SCENARIO_RE.test(scenario)) {
      local.push('scenario 必须匹配 ^[a-z][a-z0-9_-]*$（当前 ' + JSON.stringify(raw.scenario ?? null) + '）');
    }
    const protocol = raw.protocol === undefined ? 'dsh' : raw.protocol;
    if (!PROTOCOLS.includes(protocol)) {
      local.push('protocol 只允许 dsh 或 legacy（当前 ' + JSON.stringify(raw.protocol) + '）');
    }
    const aRaw = raw.a_cmd !== undefined ? raw.a_cmd : raw.a;
    const bRaw = raw.b_cmd !== undefined ? raw.b_cmd : raw.b;
    const aCheck = validateCommand(aRaw);
    const bCheck = validateCommand(bRaw);
    if (!aCheck.ok) local.push('a_cmd 非法：' + aCheck.reason);
    if (!bCheck.ok) local.push('b_cmd 非法：' + bCheck.reason);
    if (aCheck.ok && bCheck.ok) {
      if (aRaw === bRaw) local.push('a_cmd 与 b_cmd 相同，禁止 A/B 使用同一命令');
      else if (aCheck.token === bCheck.token) {
        local.push('a_cmd 与 b_cmd 使用同一命令入口 ' + aCheck.token + '，A/B 必须是不同 API');
      }
    }
    if (protocol === 'legacy') {
      const eventMode = raw.event_mode === undefined ? 'auto' : raw.event_mode;
      if (!['auto', 'count', 'capture'].includes(eventMode)) {
        local.push('event_mode 只允许 auto/count/capture（当前 ' + JSON.stringify(raw.event_mode) + '）');
      }
      validateLegacyRegex(raw.a_readback, 'a_readback', local);
      validateLegacyRegex(raw.b_readback, 'b_readback', local);
      validateLegacyRegex(raw.a_event, 'a_event', local, { event: true, eventMode });
      validateLegacyRegex(raw.b_event, 'b_event', local, { event: true, eventMode });
    }
    let postPromptMs = 0;
    if (raw.post_prompt_ms !== undefined) {
      const value = Number(raw.post_prompt_ms);
      if (!Number.isInteger(value) || value < 0 || value > 15000) local.push('post_prompt_ms 必须是 0..15000 的整数');
      else postPromptMs = value;
    }
    const cbA = raw.a_callback ?? raw.a_fn ?? raw.callbacks?.a;
    const cbB = raw.b_callback ?? raw.b_fn ?? raw.callbacks?.b;
    let callbacks = null;
    if (cbA !== undefined || cbB !== undefined) {
      if (typeof cbA !== 'string' || typeof cbB !== 'string' ||
          !/^[A-Za-z_]\w*$/.test(cbA) || !/^[A-Za-z_]\w*$/.test(cbB)) {
        local.push('a_callback/b_callback 必须成对提供且为合法 C 标识符');
      } else if (cbA === cbB) {
        local.push('a_callback 与 b_callback 不能是同一个函数');
      } else {
        callbacks = { a_callback: cbA, b_callback: cbB };
      }
    }
    const ignoreRaw = raw.ignore_patterns ?? raw.l1_ignore;
    const volatileRaw = raw.volatile_patterns ?? raw.l1_volatile;
    const ignore = compileAuxRegexes({ ignore_patterns: ignoreRaw }, 'ignore_patterns');
    const volatile = compileAuxRegexes({ volatile_patterns: volatileRaw }, 'volatile_patterns');
    if (!ignore.ok) local.push(ignore.reason);
    if (!volatile.ok) local.push(volatile.reason);
    if (local.length) {
      for (const message of local) issues.push(label + '：' + message);
      return;
    }
    seen.add(name);
    const probe = { name, scenario, a: aRaw, b: bRaw, protocol, measure: asString(raw.measure).trim() || defaultMeasure };
    if (protocol === 'legacy') {
      Object.assign(probe, { a_readback: raw.a_readback, b_readback: raw.b_readback, a_event: raw.a_event, b_event: raw.b_event,
        event_mode: raw.event_mode ?? 'auto' });
      if (postPromptMs > 0) probe.post_prompt_ms = postPromptMs;
    }
    if (callbacks) Object.assign(probe, callbacks);
    if (ignore.list.length) probe.ignore_patterns = ignore.list;
    if (volatile.list.length) probe.volatile_patterns = volatile.list;
    probes.push(probe);
  });
  return { probes, issues };
}

/** Extract every fenced `dsh-ab` or `json dsh-ab` block from a Markdown plan. */
export function extractDshAbBlocks(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let open = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (open) {
      if (/^\s*```\s*$/.test(line)) {
        if (open.dshAb) blocks.push({ info: open.info, content: open.lines.join('\n'), line: open.line });
        open = null;
      } else {
        open.lines.push(line);
      }
      continue;
    }
    const m = /^\s*```(.*)$/.exec(line);
    if (!m) continue;
    const info = m[1].trim();
    open = { info, dshAb: /^(?:json\s+)?dsh-ab$/i.test(info), line: i + 1, lines: [] };
  }
  return blocks;
}

/**
 * Parse a JSON registration document body (run-local or project-level) and
 * return the raw entries for one driver, or null when the driver is not listed.
 * Throws with a path-qualified message when the document itself is malformed.
 */
export function registrationEntriesFor(doc, driver, label) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(label + ' 顶层必须是对象');
  if (doc.schema !== undefined && doc.schema !== 'dsh.driver-ab-registrations/v1') {
    throw new Error(label + ' schema 必须是 dsh.driver-ab-registrations/v1（当前 ' + JSON.stringify(doc.schema) + '）');
  }
  if (!doc.drivers || typeof doc.drivers !== 'object' || Array.isArray(doc.drivers)) {
    throw new Error(label + ' 缺少 drivers 对象');
  }
  if (!Object.hasOwn(doc.drivers, driver)) return null;
  const entry = doc.drivers[driver];
  if (Array.isArray(entry)) return { entries: entry, error: null };
  if (entry && typeof entry === 'object' && Array.isArray(entry.probes)) return { entries: entry.probes, error: null };
  return { entries: [], error: 'registration: ' + driver + ' 的登记缺少 probes 数组（来源 ' + label + '）' };
}

// ---------------------------------------------------------------------------
// DSH_AB_EXPORT macros + C function extraction for the static probe audit
// ---------------------------------------------------------------------------

const C_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'do', 'return', 'sizeof', 'case', 'else',
  'goto', 'break', 'continue', 'default', 'typedef', 'struct', 'union', 'enum']);
const IGNORED_CALLS = new Set([...C_KEYWORDS, 'printf', 'rt_kprintf', 'snprintf', 'sprintf', 'puts', 'putchar',
  'memset', 'rt_memset', 'memcpy', 'rt_memcpy', 'memmove', 'memcmp', 'strlen', 'strcmp', 'strncmp', 'strcpy',
  'strncpy', 'strtol', 'strtoul', 'atoi', 'abs', 'min', 'max']);
const TYPE_WORDS = '(?:unsigned\\s+long|unsigned\\s+int|unsigned|signed\\s+int|signed|int|long|short|char|u?int(?:8|16|32|64)_t|u(?:8|16|32|64)_t|size_t|uintptr_t|bool)';

/** Strip C comments and keep string/char literals verbatim (for body extraction). */
export function stripComments(source) {
  const s = String(source ?? '');
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    const n = s[i + 1];
    if (c === '/' && n === '*') {
      let j = i + 2;
      while (j < s.length && !(s[j] === '*' && s[j + 1] === '/')) { out += s[j] === '\n' ? '\n' : ' '; j++; }
      out += ' ';
      i = Math.min(s.length, j + 2);
    } else if (c === '/' && n === '/') {
      let j = i + 2;
      while (j < s.length && s[j] !== '\n') { out += ' '; j++; }
      i = j;
    } else if (c === '"' || c === "'") {
      const quote = c;
      out += c;
      let j = i + 1;
      while (j < s.length) {
        out += s[j];
        if (s[j] === '\\' && j + 1 < s.length) { out += s[j + 1]; j += 2; continue; }
        if (s[j] === quote) { j++; break; }
        j++;
      }
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Collapse whitespace for body comparison; no comments remain at this point. */
function normalizeCode(code) {
  return String(code).replace(/\s+/g, '');
}

function matchBrace(text, open) {
  let depth = 0;
  let i = open;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const quote = c;
      i++;
      while (i < text.length) {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === quote) { i++; break; }
        i++;
      }
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
    i++;
  }
  return -1;
}

/**
 * Extract top-level C function definitions from test source. Returns a Map from
 * function name to { name, prefix, params, body, normalized }.
 */
export function parseCFunctions(source) {
  const text = stripComments(String(source ?? ''));
  const functions = new Map();
  const defRe = /([A-Za-z_]\w*)\s*\(((?:[^()]|\([^()]*\))*)\)\s*\{/g;
  for (const m of text.matchAll(defRe)) {
    const name = m[1];
    if (C_KEYWORDS.has(name)) continue;
    const before = text.slice(0, m.index);
    const boundary = Math.max(before.lastIndexOf(';'), before.lastIndexOf('}'), before.lastIndexOf('{'));
    let prefix = before.slice(boundary + 1).trim();
    // Preprocessor lines (#include/#define/#if...) may precede the first
    // function without a semicolon; drop them before checking the return type.
    if (prefix.includes('#')) prefix = prefix.split('\n').filter(line => !/^\s*#/.test(line)).join('\n').trim();
    if (!prefix || prefix.includes('#') || prefix.includes('=') || prefix.includes(',') || prefix.includes('(')) continue;
    // Require a type-like prefix, not a call statement.
    if (!/^(?:(?:static|inline|extern|__inline__|__always_inline|const|volatile|unsigned|signed|long|short|struct\s+\w+|enum\s+\w+)\s+)*(?:[A-Za-z_]\w*)(?:\s*\*+)?$/.test(prefix)) continue;
    if (/^(?:return|else|case|goto)$/.test(prefix)) continue;
    const open = m.index + m[0].length - 1;
    const close = matchBrace(text, open);
    if (close < 0) continue;
    if (functions.has(name)) continue;
    const body = text.slice(open + 1, close);
    functions.set(name, { name, prefix, params: m[2], body, normalized: normalizeCode(body),
      start: m.index, bodyStart: open, bodyEnd: close });
  }
  return functions;
}

/** Parse `DSH_AB_EXPORT(name, orig, native)` invocations from test source. */
export function parseExportMacros(source) {
  const text = stripComments(String(source ?? ''));
  const macros = new Map();
  const duplicates = [];
  for (const m of text.matchAll(/DSH_AB_EXPORT\s*\(\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*\)/g)) {
    const [, name, a, b] = m;
    if (macros.has(name)) { duplicates.push(name); continue; }
    macros.set(name, { name, a, b });
  }
  return { macros, duplicates };
}

function returnTypeIsInt(prefix) {
  let p = String(prefix).replace(/__attribute__\s*\(\([^)]*\)\)/g, ' ');
  p = p.replace(/\b(?:static|inline|__inline__|__always_inline|extern|const|volatile)\b/g, ' ').trim();
  return p === 'int';
}

function dshSignatureOk(fn) {
  const params = String(fn.params).replace(/\s+/g, ' ').trim();
  return returnTypeIsInt(fn.prefix) && /^struct dsh_sample\s*\*+\s*(?:[A-Za-z_]\w*)?$/.test(params);
}

function significantCalls(body) {
  const calls = new Set();
  for (const m of String(body).matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
    if (IGNORED_CALLS.has(m[1])) continue;
    calls.add(m[1]);
  }
  return calls;
}

function fieldAssignments(body, field) {
  const exprs = [];
  const patterns = [
    new RegExp('\\bout\\s*->\\s*' + field + '\\s*=\\s*([^;]+);', 'g'),
    new RegExp('\\(\\s*\\*\\s*out\\s*\\)\\s*\\.\\s*' + field + '\\s*=\\s*([^;]+);', 'g'),
  ];
  for (const re of patterns) for (const m of String(body).matchAll(re)) exprs.push(m[1].trim());
  return exprs;
}

function fieldIsWritten(body, field) {
  const re = new RegExp('\\bout\\s*->\\s*' + field + '\\s*(?:=(?!=)|\\+=|-=|\\|=|&=|\\+\\+|--)');
  const re2 = new RegExp('\\(\\s*\\*\\s*out\\s*\\)\\s*\\.\\s*' + field + '\\s*(?:=(?!=)|\\+=|-=|\\|=|&=|\\+\\+|--)');
  return re.test(body) || re2.test(body);
}

function stripOuterParens(expr) {
  let value = String(expr).trim();
  for (let i = 0; i < 8; i++) {
    if (!(value.startsWith('(') && value.endsWith(')'))) break;
    let depth = 0;
    let closesEarly = false;
    for (let j = 0; j < value.length; j++) {
      if (value[j] === '(') depth++;
      else if (value[j] === ')') {
        depth--;
        if (depth === 0 && j < value.length - 1) { closesEarly = true; break; }
      }
    }
    if (closesEarly) break;
    value = value.slice(1, -1).trim();
  }
  return value;
}

function localIsConst(name, body) {
  const declRe = new RegExp('(?:^|[;{}\\s])(?:const\\s+)?' + TYPE_WORDS + '\\s+(?:const\\s+)?\\*?\\s*' + name + '\\s*=\\s*([^;]+);');
  const m = declRe.exec(body);
  if (!m) return false;
  if (/\bvolatile\b/.test(m[0])) return false;
  if (new RegExp('&\\s*' + name + '\\b').test(body)) return false;
  const writes = [...body.matchAll(new RegExp('\\b' + name + '\\s*(?:\\+\\+|--|(?:<<|>>|\\+|-|\\*|\\/|\\||&|\\^)?=(?!=))', 'g'))];
  if (writes.length !== 1) return false;
  return isConstExpr(m[1], body, 0);
}

function isConstExpr(expr, body, depth = 0) {
  if (depth > 4) return false;
  let value = stripOuterParens(expr);
  let changed = true;
  while (changed) {
    changed = false;
    const cast = new RegExp('^\\(\\s*(?:const\\s+)?' + TYPE_WORDS + '\\s*\\*?\\s*\\)\\s*').exec(value);
    if (cast) { value = value.slice(cast[0].length).trim(); changed = true; }
    const unary = /^(?:[-+~!])\s*/.exec(value);
    if (unary && value.length > 1) { value = value.slice(unary[0].length).trim(); changed = true; }
    const next = stripOuterParens(value);
    if (next !== value) { value = next; changed = true; }
  }
  if (/^(?:0[xX][0-9a-fA-F]+|0[bB][01]+|\d+)(?:[uUlL]*)$/.test(value)) return true;
  if (/^'(?:\\.|[^'\\])'$/.test(value)) return true;
  if (/^"(?:\\.|[^"\\])*"$/.test(value)) return true;
  if (/^(?:true|false|NULL)$/.test(value)) return true;
  if (/^[A-Za-z_]\w*$/.test(value)) return localIsConst(value, body);
  return false;
}

// ---------------------------------------------------------------------------
// Event-source / readback taint audit for DSH callbacks (review P0 item 3).
//
// Counting successful API calls (`done++` after open/ioctl/close, a fixed
// two-read config loop, ...) is NOT a completion event: it reports the same
// number for "hardware did nothing" and "hardware completed". The audit below
// accepts out->events only when the expression is rooted in an observed
// source (ISR/volatile counter, event/count/status getter, register read, API
// output parameter, or an event/status field of an API-filled snapshot) and
// rejects local accumulators, API return/status codes and constants.
// out->readback must come from a measured value (register read, API output
// parameter / snapshot field, measured getter), never from a constant, an API
// status code, a local accumulator, an uninitialized local or a static
// register-base/address metadata field.
//
// This is intentionally a small conservative data-flow pass, not a C parser.
// ---------------------------------------------------------------------------

const EVENT_TOKENS = new Set(['count', 'counts', 'cnt', 'counter', 'counters', 'complete', 'completed',
  'completion', 'completions', 'event', 'events', 'evt', 'irq', 'irqs', 'isr', 'intr', 'interrupt',
  'interrupts', 'vsync', 'vblank', 'hblank', 'flag', 'flags', 'status', 'stat', 'done', 'tick', 'ticks',
  'timeleft', 'remain', 'remaining', 'delta', 'elapsed', 'overflow', 'edge', 'edges', 'pulse', 'pulses',
  'frame', 'frames', 'read', 'reads', 'recv', 'receive', 'received']);
const EVENT_SUBSTRINGS = ['count', 'counter', 'complete', 'irq', 'vsync', 'vblank', 'timeleft', 'overflow',
  'status', 'flag'];
const ACTION_TOKENS = new Set(['init', 'deinit', 'uninit', 'open', 'close', 'release', 'configure', 'set',
  'enable', 'disable', 'start', 'stop', 'control', 'ioctl', 'write', 'send', 'reset', 'clear', 'clr',
  'request', 'free', 'alloc', 'register', 'unregister', 'suspend', 'resume', 'feed', 'kick', 'arm',
  'disarm', 'create', 'delete', 'destroy', 'remove', 'add', 'del', 'put', 'lock', 'unlock', 'bind',
  'unbind', 'attach', 'detach', 'update', 'modify', 'apply', 'prepare', 'setup', 'teardown', 'flush',
  'drain', 'wait', 'delay', 'sleep', 'print', 'log', 'probe', 'toggle', 'select', 'mux', 'mute', 'unmute',
  'assert', 'deassert', 'claim', 'finish', 'abort', 'cancel', 'restart', 'reboot', 'erase', 'burn',
  'save', 'load', 'store', 'power', 'poweron', 'poweroff']);
const HANDLE_TOKENS = new Set(['handle', 'find', 'lookup', 'client', 'host', 'ctx', 'context', 'ptr',
  'instance', 'object', 'device', 'dev']);
const BASE_ADDRESS_FIELD_RE = /^(?:reg_?base|base|base_?addr|addr|address|paddr|phys|phys_?addr|iobase|io_?base|mmio_?base|map_?base|hw_?base|register_?base)$/i;
const C_TYPE_WORDS = new Set(['const', 'volatile', 'static', 'extern', 'register', 'unsigned', 'signed',
  'long', 'short', 'int', 'char', 'void', 'bool', '_Bool', 'size_t', 'uintptr_t', 'uint8_t', 'uint16_t',
  'uint32_t', 'uint64_t', 'int8_t', 'int16_t', 'int32_t', 'int64_t', 'u8', 'u16', 'u32', 'u64', 's8',
  's16', 's32', 's64', 'struct', 'enum', 'union', 'in', 'out']);
const DECL_KEYWORDS = new Set(['return', 'if', 'else', 'for', 'while', 'switch', 'case', 'default', 'goto',
  'break', 'continue', 'do', 'typedef', 'sizeof']);
const DECL_TYPE_TOKEN = '(?:struct\\s+[A-Za-z_]\\w*|enum\\s+[A-Za-z_]\\w*|union\\s+[A-Za-z_]\\w*|[A-Za-z_]\\w*)';
const DECL_QUALIFIERS = '(?:(?:const|volatile|static|register|extern|unsigned|signed|long|short)\\s+)*';
const DECL_PREFIX_RE = new RegExp('^(' + DECL_QUALIFIERS + DECL_TYPE_TOKEN + '\\s+(?!\\s*[=;,)])' + ')');
const DECL_STMT_RE = new RegExp('(?:^|(?<=[;{}]))\\s*(' + DECL_QUALIFIERS + DECL_TYPE_TOKEN + '\\s+(?!\\s*[=;,)])' + '[^;]*);', 'g');

function nameTokens(name) {
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase().split('_').filter(Boolean);
}

function looksLikeEventName(name) {
  const tokens = nameTokens(name);
  if (tokens.some(t => EVENT_TOKENS.has(t))) return true;
  const compact = String(name).toLowerCase();
  return EVENT_SUBSTRINGS.some(s => compact.includes(s));
}

function isActionName(name) {
  return nameTokens(name).some(t => ACTION_TOKENS.has(t));
}

function isHwReadCall(name) {
  const n = String(name).toLowerCase();
  return /^(?:read[lwbq]?|__raw_read[lwbq]?|ioread\d*|mmio_read\w*)$/.test(n) ||
    /^hal_/.test(n) ||
    /(?:^|_)read_(?:reg|regs|hw|raw|status|flag|cnt|counter|count)(?:_|$)/.test(n) ||
    /(?:^|_)(?:reg|mmio|hw)_read(?:_|$)/.test(n);
}

function looksLikeHandleCall(name) {
  const tokens = nameTokens(name);
  if (tokens.some(t => HANDLE_TOKENS.has(t))) return true;
  return /handle/i.test(String(name));
}

function argsHaveAddressOf(args) {
  return /&(?!&)\s*[A-Za-z_]\w*/.test(String(args ?? ''));
}

function classifyCall(name, args) {
  if (IGNORED_CALLS.has(name)) return { kind: 'ignored', name };
  const action = isActionName(name);
  if (!action && isHwReadCall(name)) return { kind: 'hw', name };
  if (looksLikeEventName(name) && (!action || nameTokens(name).some(t => t === 'get' || t === 'read' || t === 'recv' || t === 'receive'))) {
    return { kind: 'event', name };
  }
  if (action) return { kind: 'status', name };
  if (argsHaveAddressOf(args)) return { kind: 'status', name };
  if (looksLikeHandleCall(name)) return { kind: 'handle', name };
  return { kind: 'value', name };
}

function matchParen(text, open) {
  let depth = 0;
  let i = open;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const quote = c;
      i++;
      while (i < text.length) {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === quote) { i++; break; }
        i++;
      }
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return i; }
    i++;
  }
  return -1;
}

function parseCalls(text) {
  const calls = [];
  const re = /\b([A-Za-z_]\w*)\s*\(/g;
  let m;
  while ((m = re.exec(text))) {
    if (C_KEYWORDS.has(m[1])) continue;
    const open = m.index + m[0].length - 1;
    const close = matchParen(text, open);
    if (close < 0) continue;
    calls.push({ name: m[1], args: text.slice(open + 1, close), start: m.index, end: close + 1 });
    re.lastIndex = m.index + m[0].length; // keep scanning nested calls too
  }
  return calls;
}

function stripCasts(text) {
  let value = String(text ?? '');
  let prev;
  do {
    prev = value;
    value = value.replace(/\(\s*(?:const\s+|volatile\s+)?(?:struct\s+[A-Za-z_]\w*|enum\s+[A-Za-z_]\w*|union\s+[A-Za-z_]\w*|[A-Za-z_]\w*_t|u8|u16|u32|u64|s8|s16|s32|s64|unsigned|signed|long|short|int|char|void|bool|size_t|uintptr_t)(?:\s+[A-Za-z_]\w*)*\s*\*+\s*\)/g, ' ');
  } while (value !== prev);
  value = value.replace(/\(\s*(?:const\s+)?(?:unsigned\s+long|unsigned\s+int|unsigned|signed\s+int|signed|int|long|short|char|u?int(?:8|16|32|64)_t|size_t|uintptr_t|bool)\s*\)/g, ' ');
  return value;
}

function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1);
    else if (c === separator && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts;
}

function parseDeclarators(rest) {
  const out = [];
  for (const part of splitTopLevel(rest, ',')) {
    const m = /^\s*(?:\*\s*(?:const\s+|volatile\s+)*)*([A-Za-z_]\w*)\s*(\[[^\]]*\])?\s*(?:=\s*([\s\S]*))?$/.exec(part);
    if (!m) continue;
    out.push({ name: m[1], array: Boolean(m[2]), init: m[3] === undefined ? null : m[3].trim() });
  }
  return out;
}

function looksLikePrototype(rest) {
  return /^(?:\*\s*)*[A-Za-z_]\w*\s*\(/.test(String(rest ?? '').trim());
}

/** Extract local variable declarations (name + initializer) from a C body. */
function parseLocalDeclarations(body) {
  const text = String(body ?? '');
  const out = [];
  DECL_STMT_RE.lastIndex = 0;
  let m;
  while ((m = DECL_STMT_RE.exec(text))) {
    const stmt = m[1];
    const first = /^\s*([A-Za-z_]\w*)/.exec(stmt)?.[1] ?? '';
    if (DECL_KEYWORDS.has(first)) continue;
    const prefix = DECL_PREFIX_RE.exec(stmt);
    if (!prefix) continue;
    const rest = stmt.slice(prefix[0].length);
    if (!rest.trim() || looksLikePrototype(rest)) continue;
    const decls = parseDeclarators(rest);
    if (!decls.length) continue;
    const stmtStart = m.index + m[0].indexOf(m[1]);
    const stmtEnd = stmtStart + m[1].length;
    for (const d of decls) out.push({ ...d, stmtStart, stmtEnd });
  }
  return out;
}

function freshFlags() {
  return { eventMeasured: false, valueMeasured: false, apiStatus: false, accumulator: false,
    hasCallSource: false, badBaseAddr: false, handle: false, uninitialized: false, constant: false };
}

function mergeFlags(into, from) {
  for (const key of Object.keys(into)) if (from[key]) into[key] = true;
}

function parseFileScope(rawText, functions) {
  let text = String(rawText ?? '');
  // Blank preprocessor lines, then mask whole function definitions so only
  // top-level declarations remain for the variable scan.
  text = text.replace(/^[ \t]*#(?:[^\n]*\\\n)*[^\n]*/gm, m => ' '.repeat(m.length));
  const spans = [];
  for (const fn of [...functions.values()].sort((a, b) => a.start - b.start)) {
    const before = text.slice(0, fn.start);
    const boundary = Math.max(before.lastIndexOf(';'), before.lastIndexOf('}'), before.lastIndexOf('{'));
    spans.push([Math.max(0, boundary + 1), fn.bodyEnd + 1]);
  }
  let masked = '';
  let pos = 0;
  for (const [s, e] of spans) {
    if (s < pos) continue;
    masked += text.slice(pos, s) + ' '.repeat(Math.max(0, e - s));
    pos = e;
  }
  masked += text.slice(pos);
  const vars = new Map();
  for (const chunk of masked.split(';')) {
    const stmt = chunk.trim();
    if (!stmt || stmt.includes('#') || /^\s*typedef\b/.test(stmt)) continue;
    const first = /^([A-Za-z_]\w*)/.exec(stmt)?.[1] ?? '';
    if (DECL_KEYWORDS.has(first)) continue;
    const prefix = DECL_PREFIX_RE.exec(stmt);
    if (!prefix) continue;
    const rest = stmt.slice(prefix[0].length);
    if (!rest.trim() || looksLikePrototype(rest)) continue;
    const quals = prefix[0];
    for (const d of parseDeclarators(rest)) {
      if (vars.has(d.name)) continue;
      vars.set(d.name, { name: d.name, volatile: /\bvolatile\b/.test(quals), atomic: /\b_Atomic\b/.test(quals),
        const: /\bconst\b/.test(quals), array: d.array, init: d.init, incrementers: new Set() });
    }
  }
  for (const info of vars.values()) {
    const esc = escapeRegExp(info.name);
    const incRe = new RegExp('(?<![.\\w>])' + esc + '\\s*(?:\\+\\+|--)|(?:\\+\\+|--)\\s*' + esc + '\\b|(?<![.\\w>])' + esc + '\\s*(?:\\+=|-=|\\|=|&=|\\^=|<<=|>>=)');
    const selfRe = new RegExp('(?<![.\\w>])' + esc + '\\s*=\\s*(?!=)([^;]*)\\b' + esc + '\\b');
    for (const [name, fn] of functions) {
      if (incRe.test(fn.body) || selfRe.test(fn.body)) info.incrementers.add(name);
    }
  }
  return { vars };
}

function buildCallbackContext(fn, functions, fileScope) {
  const body = fn.body;
  const locals = new Map();
  for (const d of parseLocalDeclarations(body)) {
    if (locals.has(d.name)) continue;
    locals.set(d.name, { name: d.name, init: d.init, array: d.array, stmtStart: d.stmtStart, stmtEnd: d.stmtEnd,
      addrApi: [], assigns: [], inc: false, compound: false, selfAssign: false });
  }
  for (const c of parseCalls(body)) {
    if (IGNORED_CALLS.has(c.name)) continue;
    for (const am of c.args.matchAll(/&(?!&)\s*([A-Za-z_]\w*)/g)) {
      const info = locals.get(am[1]);
      if (info) info.addrApi.push(c.name);
    }
  }
  for (const info of locals.values()) {
    const esc = escapeRegExp(info.name);
    const plain = new RegExp('(?<![.\\w>])' + esc + '\\s*=\\s*(?!=)([^;]+);', 'g');
    for (const m of body.matchAll(plain)) {
      if (m.index >= info.stmtStart && m.index < info.stmtEnd) continue;
      const rhs = m[1].trim();
      info.assigns.push(rhs);
      if (new RegExp('\\b' + esc + '\\b').test(rhs)) info.selfAssign = true;
    }
    if (new RegExp('(?<![.\\w>])' + esc + '\\s*(?:\\+\\+|--)|(?:\\+\\+|--)\\s*' + esc + '\\b').test(body)) info.inc = true;
    if (new RegExp('(?<![.\\w>])' + esc + '\\s*(?:\\+=|-=|\\*=|\\/=|%=|\\|=|&=|\\^=|<<=|>>=)').test(body)) info.compound = true;
  }
  const fieldAssigns = new Map();
  for (const m of body.matchAll(/\b([A-Za-z_]\w*)\s*(?:\.|->)\s*([A-Za-z_]\w*)\s*=\s*(?!=)([^;]+);/g)) {
    if (m[1] === 'out') continue;
    const key = m[1] + '.' + m[2];
    if (!fieldAssigns.has(key)) fieldAssigns.set(key, []);
    fieldAssigns.get(key).push(m[3].trim());
  }
  return { fn, body, locals, fieldAssigns, fileScope, localCache: new Map(), globalCache: new Map(),
    evaluating: new Set(), globalEvaluating: new Set() };
}

function evalExpr(expr, ctx, depth = 0) {
  const res = freshFlags();
  if (depth > 8) return res;
  const text = stripCasts(String(expr ?? ''));
  const calls = parseCalls(text);
  for (const c of calls) {
    const cls = classifyCall(c.name, c.args);
    if (cls.kind === 'ignored') continue;
    res.hasCallSource = true;
    if (cls.kind === 'hw' || cls.kind === 'event') { res.eventMeasured = true; res.valueMeasured = true; }
    else if (cls.kind === 'value') res.valueMeasured = true;
    else if (cls.kind === 'handle') res.handle = true;
    else if (cls.kind === 'status') res.apiStatus = true;
  }
  let blanked = text;
  for (const c of [...calls].sort((a, b) => b.start - a.start)) {
    blanked = blanked.slice(0, c.start) + ' '.repeat(c.end - c.start) + blanked.slice(c.end);
  }
  blanked = blanked.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, m => ' '.repeat(m.length));
  const consumed = [];
  for (const m of blanked.matchAll(/\b([A-Za-z_]\w*)\s*((?:(?:\.|->)\s*[A-Za-z_]\w*)+)/g)) {
    const base = m[1];
    if (C_TYPE_WORDS.has(base)) continue;
    const fields = m[2].split(/\.|->/).map(s => s.trim()).filter(Boolean);
    mergeFlags(res, evalFieldAtom(base, fields, ctx, depth));
    consumed.push([m.index, m.index + m[0].length]);
  }
  let rest = blanked;
  for (const [s, e] of consumed.sort((a, b) => b[0] - a[0])) rest = rest.slice(0, s) + ' '.repeat(e - s) + rest.slice(e);
  // A field reached directly through a call result (e.g. get_handle()->status):
  // calls were blanked above, so any leftover `->field`/`.field` is call-rooted.
  for (const m of rest.matchAll(/(?:->|\.)\s*([A-Za-z_]\w*)/g)) {
    mergeFlags(res, evalFieldAtom('<call>', [m[1]], ctx, depth));
  }
  rest = rest.replace(/(?:->|\.)\s*[A-Za-z_]\w*/g, m => ' '.repeat(m.length));
  for (const m of rest.matchAll(/\b([A-Za-z_]\w*)\b/g)) {
    const name = m[1];
    if (C_TYPE_WORDS.has(name)) continue;
    if (/^(?:true|false|NULL)$/.test(name)) continue;
    if (/^[A-Z][A-Z0-9_]*$/.test(name)) { res.constant = true; continue; }
    if (ctx.locals.has(name)) mergeFlags(res, evalLocal(name, ctx, depth + 1));
    else if (ctx.fileScope.vars.has(name)) mergeFlags(res, evalGlobal(name, ctx, depth + 1));
    else res.uninitialized = true;
  }
  return res;
}

function evalFieldAtom(base, fields, ctx, depth) {
  const res = freshFlags();
  const leaf = fields[fields.length - 1];
  if (BASE_ADDRESS_FIELD_RE.test(leaf)) { res.badBaseAddr = true; return res; }
  let snapshot = false;
  let baseRes = null;
  if (base === '<call>') snapshot = true;
  else if (ctx.locals.has(base)) {
    baseRes = evalLocal(base, ctx, depth + 1);
    snapshot = Boolean(baseRes.hasCallSource || baseRes.valueMeasured || baseRes.eventMeasured || baseRes.handle);
  } else if (ctx.fileScope.vars.has(base)) snapshot = true;
  else if (/^[A-Z][A-Z0-9_]*$/.test(base)) snapshot = true;
  if (baseRes) {
    if (baseRes.accumulator) res.accumulator = true;
    if (baseRes.apiStatus) res.apiStatus = true;
    if (baseRes.hasCallSource || baseRes.handle) res.hasCallSource = true;
  }
  const fallback = () => {
    const key = base + '.' + leaf;
    const exprs = ctx.fieldAssigns.get(key) ?? (fields.length > 1 ? ctx.fieldAssigns.get(base + '.' + fields.join('.')) : undefined) ?? [];
    for (const e of exprs) mergeFlags(res, evalExpr(e, ctx, depth + 1));
  };
  if (snapshot) {
    res.valueMeasured = true;
    if (looksLikeEventName(leaf)) res.eventMeasured = true;
    return res;
  }
  fallback();
  if (looksLikeEventName(leaf) && (res.valueMeasured || res.eventMeasured)) res.eventMeasured = true;
  if (!res.valueMeasured && !res.eventMeasured && !res.apiStatus && !res.accumulator) res.uninitialized = true;
  return res;
}

function evalLocal(name, ctx, depth = 0) {
  if (ctx.localCache.has(name)) return ctx.localCache.get(name);
  if (ctx.evaluating.has(name) || depth > 12) return freshFlags();
  const info = ctx.locals.get(name);
  if (!info) return freshFlags();
  ctx.evaluating.add(name);
  const res = freshFlags();
  if (info.addrApi.length) {
    res.hasCallSource = true;
    res.valueMeasured = true;
    res.eventMeasured = true; // output parameter filled by an API call (e.g. count/status)
  }
  if (info.inc || info.compound || info.selfAssign) res.accumulator = true;
  if (info.init !== null) mergeFlags(res, evalExpr(info.init, ctx, depth + 1));
  for (const e of info.assigns) mergeFlags(res, evalExpr(e, ctx, depth + 1));
  if (!res.valueMeasured && !res.eventMeasured && !res.apiStatus && !res.accumulator && !res.hasCallSource &&
      !res.badBaseAddr && !res.handle) {
    if (info.init === null && info.assigns.length === 0) res.uninitialized = true;
    else if (isConstExpr(name, ctx.body)) res.constant = true;
  }
  ctx.evaluating.delete(name);
  ctx.localCache.set(name, res);
  return res;
}

function evalGlobal(name, ctx, depth = 0) {
  if (ctx.globalCache.has(name)) return ctx.globalCache.get(name);
  if (ctx.globalEvaluating.has(name) || depth > 12) return freshFlags();
  ctx.globalEvaluating.add(name);
  const info = ctx.fileScope.vars.get(name);
  const res = freshFlags();
  const esc = escapeRegExp(name);
  if (info) {
    if (info.volatile || info.atomic) { res.eventMeasured = true; res.valueMeasured = true; }
    if (info.incrementers.size) {
      if (info.incrementers.has(ctx.fn.name)) res.accumulator = true; // incremented inside the probe itself
      else { res.eventMeasured = true; res.valueMeasured = true; } // ISR / helper counter
    }
    if (looksLikeEventName(name) && !res.accumulator) { res.eventMeasured = true; res.valueMeasured = true; }
  }
  const plain = new RegExp('(?<![.\\w>])' + esc + '\\s*=\\s*(?!=)([^;]+);', 'g');
  for (const m of ctx.body.matchAll(plain)) mergeFlags(res, evalExpr(m[1], ctx, depth + 1));
  if (!res.eventMeasured && !res.valueMeasured && !res.apiStatus && !res.accumulator && !res.constant && !res.uninitialized) {
    if (!info || (info.init === null && info.incrementers.size === 0)) res.constant = true;
  }
  ctx.globalEvaluating.delete(name);
  ctx.globalCache.set(name, res);
  return res;
}

function auditEventsExpr(expr, ctx) {
  if (isConstExpr(expr, ctx.body)) return 'events 仅回填常量';
  const res = evalExpr(expr, ctx, 0);
  if (res.accumulator) {
    return 'events 来自本地累加器/回调内自增计数（按 API 调用次数或返回值累加），不是真实完成事件';
  }
  if (res.eventMeasured) return null;
  if (res.uninitialized && !res.apiStatus && !res.hasCallSource) return 'events 引用未初始化/未写入的本地变量，不是真实完成事件';
  if (res.apiStatus || res.hasCallSource || res.handle || res.valueMeasured) {
    return 'events 仅来自 API 返回值/状态码或非事件配置快照，不是真实完成事件';
  }
  return 'events 不是真实完成事件（须来自 volatile/ISR 计数器、事件类 getter、寄存器读或 API 输出的事件字段）';
}

function auditReadbackExpr(expr, ctx) {
  if (isConstExpr(expr, ctx.body)) return 'readback 仅回填常量';
  const res = evalExpr(expr, ctx, 0);
  if (res.badBaseAddr && !res.valueMeasured && !res.eventMeasured) return 'readback 仅回填静态寄存器基址/地址字段，不是实测值';
  if (res.accumulator) return 'readback 来自本地累加器/计数，不是实测值';
  if (res.valueMeasured || res.eventMeasured) return null;
  if (res.apiStatus || res.hasCallSource || res.handle) return 'readback 仅来自 API 返回值/状态码或句柄，不是实测值';
  if (res.uninitialized) return 'readback 引用未初始化/未写入的本地变量，不是实测值';
  return 'readback 不是实测值（须来自寄存器读、API 输出参数/快照字段或实测 getter）';
}

function auditCallbackPair(probe, callbacks, functions, protocol, fileScope) {
  const issues = [];
  const [aName, bName] = callbacks;
  const fa = functions.get(aName);
  const fb = functions.get(bName);
  if (!fa) issues.push('缺回调函数 ' + aName);
  if (!fb) issues.push('缺回调函数 ' + bName);
  if (!fa || !fb) return issues;
  if (protocol === 'dsh') {
    for (const [fn, f] of [[aName, fa], [bName, fb]]) {
      if (!dshSignatureOk(f)) issues.push('回调 ' + fn + ' 签名必须为 int ' + fn + '(struct dsh_sample *out)');
    }
  }
  if (fa.normalized === fb.normalized) issues.push('两侧回调函数体归一化后相同');
  const callsA = significantCalls(fa.body);
  const callsB = significantCalls(fb.body);
  if (callsA.size && callsA.size === callsB.size && [...callsA].every(x => callsB.has(x))) {
    issues.push('两侧回调只调用相同 API：' + [...callsA].sort().join(', '));
  }
  if (protocol === 'dsh') {
    for (const [fn, f] of [[aName, fa], [bName, fb]]) {
      const ctx = buildCallbackContext(f, functions, fileScope);
      const rb = fieldAssignments(f.body, 'readback');
      const ev = fieldAssignments(f.body, 'events');
      if (!fieldIsWritten(f.body, 'readback')) issues.push('回调 ' + fn + ' 未写入 out->readback');
      else if (!rb.length) issues.push('回调 ' + fn + ' 的 readback 不是简单赋值，无法静态审计实测来源');
      else {
        const found = new Set();
        for (const e of rb) { const msg = auditReadbackExpr(e, ctx); if (msg) found.add(msg); }
        if (found.size === rb.length && [...found].every(m => m === 'readback 仅回填常量')) {
          issues.push('回调 ' + fn + ' 的 readback 仅回填常量');
        } else for (const msg of found) issues.push('回调 ' + fn + ' ' + msg);
      }
      if (!fieldIsWritten(f.body, 'events')) issues.push('回调 ' + fn + ' 未写入 out->events');
      else if (!ev.length) issues.push('回调 ' + fn + ' 的 events 不是简单赋值，无法静态审计真实事件来源');
      else {
        const found = new Set();
        for (const e of ev) { const msg = auditEventsExpr(e, ctx); if (msg) found.add(msg); }
        if (found.size === ev.length && [...found].every(m => m === 'events 仅回填常量')) {
          issues.push('回调 ' + fn + ' 的 events 仅回填常量');
        } else for (const msg of found) issues.push('回调 ' + fn + ' ' + msg);
      }
    }
  }
  return issues;
}

/**
 * Static probe audit (docs §4.1): callbacks exist, signature matches, bodies
 * differ after normalization, do not only call the same API / fill constants,
 * and the probe has a real output path (DSH markers for dsh, complete regexes
 * for legacy). Runtime-only questions stay for cases.
 */
export function auditProbes({ driver, probes, source, sourceKind = 'explicit', macros = new Map() }) {
  const issues = [];
  if (!source) return issues;
  const text = stripComments(String(source));
  const functions = parseCFunctions(text);
  const fileScope = parseFileScope(text, functions);
  const hasDshOutput = /\bdsh_measure\s*\(/.test(source) || macros.size > 0;
  for (const probe of probes) {
    const protocol = probe.protocol ?? 'dsh';
    let callbacks = null;
    if (probe.a_callback && probe.b_callback) callbacks = [probe.a_callback, probe.b_callback];
    else if (macros.has(probe.name)) callbacks = [macros.get(probe.name).a, macros.get(probe.name).b];
    else if (probe.name === driver && protocol === 'dsh' && sourceKind !== 'explicit') callbacks = ['probe_original', 'probe_native'];
    const local = [];
    if (callbacks) {
      local.push(...auditCallbackPair(probe, callbacks, functions, protocol, fileScope));
    } else if (protocol === 'dsh' && !hasDshOutput) {
      local.push('dsh 协议缺 dsh_measure/DSH_AB_EXPORT 输出标记，需提供 a_callback/b_callback 或真实 DSH 标记');
    }
    for (const message of local) issues.push('probe_audit: ' + probe.name + ' ' + message);
  }
  return [...new Set(issues)];
}

// ---------------------------------------------------------------------------
// Echo sampling: dsh protocol and legacy regex protocol
// ---------------------------------------------------------------------------

const INVALID_RE = /DSH_FAIL|unknown command|command not found|exception|assert failed|panic|fault|rtt2los:.*interrupt/i;

export function toLines(value) {
  if (Array.isArray(value)) return value.map(line => String(line).trim());
  return String(value ?? '').split(/\r\n?|\n/).map(line => line.trim());
}

function sampleDsh(probe, lines) {
  const name = probe.name;
  check(lines.filter(line => line === 'DSH_RESULT ' + name + ' ok').length === 1, name + ' 缺成功判据');
  function get(prefix) {
    const matches = lines.filter(line => line.startsWith(prefix + ' ' + name + ' '));
    const value = matches[0]?.split(' ')[2];
    check(matches.length === 1 && /^\d+$/.test(value), name + ' 缺少唯一的 ' + prefix);
    return value;
  }
  const events = get('DSH_EVENT');
  check(Number(events) > 0, name + ' 未记录实际事件');
  return { snapshot: 'readback=' + get('DSH_SNAP') + '\n', events, protocol: 'dsh' };
}

function compilePatterns(patterns) {
  if (!Array.isArray(patterns)) return [];
  return patterns.map(pattern => { try { return new RegExp(pattern); } catch { return null; } }).filter(Boolean);
}

function fullyIgnored(line, patterns) {
  return patterns.some(re => { const m = re.exec(line); return m !== null && m[0] === line; });
}

/**
 * Reply text used for legacy readback/event extraction: prompt, hub markers
 * and the echoed command are removed, everything else is kept. Ignore/volatile
 * patterns are L1/failure-regex aids only — an event may legitimately be
 * counted on a line that L1 ignores (e.g. an ignored vendor completion line),
 * and volatile lines are real measured output used for L2/L3. Regexes still
 * have to match exactly once (or, for counted events, at least once).
 */
export function legacyReplyText(probe, lines) {
  const commands = new Set([probe.a, probe.b].filter(Boolean));
  return lines.map(line => String(line).trim()).filter(line => {
    if (!line) return false;
    if (line === 'aic />') return false;
    if (/^\[hub \d\d:\d\d:\d\d\] >>> /.test(line)) return false;
    if (commands.has(line)) return false;
    if (line.startsWith('[hub ')) return false;
    if (commands.has(line.replace(/^aic \/>\s*/, ''))) return false;
    return true;
  }).join('\n');
}

function extractLegacy(probe, text, field) {
  const pattern = probe[field];
  if (typeof pattern !== 'string' || !pattern.length) throw new Error(probe.name + ' legacy 缺 ' + field + ' 正则');
  const matches = [...text.matchAll(new RegExp(pattern, 'gm'))];
  check(matches.length === 1, probe.name + ' legacy ' + field + ' 需恰好匹配一次（实际 ' + matches.length + ' 次）');
  const value = matches[0][1];
  check(typeof value === 'string' && value.length > 0 && !/[\r\n]/.test(value), probe.name + ' legacy ' + field + ' 未捕获到有效值');
  return value;
}

function normalizeReadbackValue(raw) {
  const value = String(raw).trim();
  check(value.length > 0 && value.length <= 256, 'legacy readback 为空或超过 256 字符');
  if (/^0[xX][0-9a-fA-F]+$/.test(value)) {
    const n = Number.parseInt(value, 16);
    if (Number.isSafeInteger(n)) return String(n);
  } else if (/^\d+$/.test(value)) {
    const n = Number(value);
    if (Number.isSafeInteger(n)) return String(n);
  }
  return value;
}

function sampleLegacy(probe, lines, side) {
  const text = legacyReplyText(probe, lines);
  const readback = normalizeReadbackValue(extractLegacy(probe, text, side + '_readback'));
  const field = side + '_event';
  const pattern = probe[field];
  if (typeof pattern !== 'string' || !pattern.length) throw new Error(probe.name + ' legacy 缺 ' + field + ' 正则');
  const mode = probe.event_mode ?? 'auto';
  let groups;
  try { groups = countCaptureGroups(pattern); } catch (error) { throw new Error(probe.name + ' legacy ' + field + ' 正则无法编译：' + error.message); }
  // Event integrity (docs §4.1 + lead ruling): an event regex with exactly one
  // capture group extracts a positive integer; without a capture group it counts
  // actual event matches in the reply (never a clock/row-index/length value).
  const useCount = mode === 'count' || (mode === 'auto' && groups === 0);
  let matches;
  try { matches = [...text.matchAll(new RegExp(pattern, 'gm'))]; } catch (error) { throw new Error(probe.name + ' legacy ' + field + ' 正则无法编译：' + error.message); }
  let events;
  if (useCount) {
    if (!matches.length) throw new Error(probe.name + ' legacy ' + field + ' 未匹配到任何事件');
    if (matches.length > 100000) throw new Error(probe.name + ' legacy ' + field + ' 匹配次数异常（' + matches.length + '）');
    events = matches.length;
  } else {
    if (matches.length !== 1) throw new Error(probe.name + ' legacy ' + field + ' 需恰好匹配一次（实际 ' + matches.length + ' 次）');
    const value = matches[0][1];
    if (typeof value !== 'string' || !value.length || /[\r\n]/.test(value)) throw new Error(probe.name + ' legacy ' + field + ' 未捕获到有效值');
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(probe.name + ' legacy ' + field + ' 必须捕获十进制整数');
    events = Number(value);
    if (events <= 0) throw new Error(probe.name + ' legacy ' + field + ' 必须为正事件计数');
  }
  return { snapshot: 'readback=' + readback + '\n', events: String(events), protocol: 'legacy' };
}

/**
 * Parse the real echo for one probe side. `side` is 'a' or 'b'; dsh protocol
 * keeps the original DSH_RESULT/DSH_SNAP/DSH_EVENT contract.
 */
export function sampleProbe(probe, value, side = 'a') {
  const lines = toLines(value);
  // Ignore-pattern lines are L1 noise (e.g. old vendor paths printing
  // `rtt2los: mutex take in interrupt` inside an otherwise successful reply),
  // and volatile lines are declared real-but-varying output; neither should
  // trip the failure regex. Everything else is checked as before.
  const ignored = [...compilePatterns(probe.ignore_patterns), ...compilePatterns(probe.volatile_patterns)];
  const checked = ignored.length ? lines.filter(line => !fullyIgnored(line, ignored)) : lines;
  check(!checked.some(line => INVALID_RE.test(line)), probe.name + ' 命令失败或板上异常');
  const protocol = probe.protocol ?? 'dsh';
  if (protocol === 'legacy') return sampleLegacy(probe, lines, side);
  if (protocol !== 'dsh') throw new Error(probe.name + ' 未知协议 ' + protocol);
  return sampleDsh(probe, lines);
}

// ---------------------------------------------------------------------------
// Hardware blocker judgment — exact JS mirror of src/drvport/coverage.ts §5.
// verify.mjs/linkReport prefer common.mjs's isHardwareBlocker when exported,
// and fall back to this mirror so standalone installs stay consistent.
// ---------------------------------------------------------------------------

export const HARDWARE_BLOCKER_KINDS = ['hardware_missing', 'board_variant', 'unsupported_in_sdk'];
export const SOFTWARE_BLOCKER_KINDS = ['software', 'coverage_gap', 'incomplete', 'unknown'];

export const HARDWARE_REASON_RE = new RegExp([
  '该板缺少', '该板无', '该板未装', '该板未焊接', '该板未贴片', '该板未引出',
  '本板缺少', '本板无', '本板未装', '本板未焊接', '本板未贴片', '本板未引出',
  '板载无', '板子缺少', '板子未装', '板子未焊接',
  '目标板(?:无|没有|缺少|未装|未焊接|未贴片|未引出)',
  '开发板(?:无|没有|缺少|未装|未焊接|未贴片|未引出)',
  '无此硬件', '无该硬件', '无硬件', '缺少硬件', '硬件缺失', '硬件不具备', '硬件不支持', '硬件不可用', '无对应硬件',
  '未装', '未焊接', '未贴片', '未引出',
  '无\\s*[^，。；;\\n]{0,28}硬件',
  '无\\s*[A-Za-z0-9_-]*\\s*Kconfig', '硬件定义', 'Kconfig[^，。；;\\n]{0,12}硬件',
  '\\bboard\\s+(?:lacks?|has\\s+no|does\\s+not\\s+have|missing)\\b',
  '\\bno\\s+[^.\\n]{0,40}hardware\\b',
  '\\bhardware\\s+(?:missing|absent|unavailable|not\\s+present)\\b',
  '\\bnot\\s+(?:populated|welded|soldered|mounted|fitted|present|available)\\b',
  '\\babsent\\s+on\\s+(?:this\\s+)?board\\b',
  '\\bunsupported\\b', '\\bnot\\s+supported\\b',
].join('|'), 'i');

export const SOFTWARE_INCOMPLETE_RE =
  /占位|placeholder|\bstub\b|residual|残余|部分|未完成|需重写|需要重写|待重写|待实现|待补|待完善|未实现|尚未实现|未迁移|待迁移|未接入|骨架|skeleton|incomplete|partial|\bTODO\b|\bFIXME\b/i;

export function isCoverageGap(reason) {
  const text = String(reason ?? '');
  return /\bbatch[-_ ](?:incomplete|coverage[-_ ]gap)\b|\bcoverage[-_ ]gap\b|\bonly\s+\d+\s+(?:paired\s+)?A\/B\s+(?:pairs|scenarios)\b/i.test(text) ||
    /\b(?:missing|no)\s+(?:logs\/)?ab-plan\b|批次(?:未完成|不完整)|(?:用例|场景|测试)覆盖(?:缺口|不足|不全)|(?:缺少|缺失|未生成)\s*(?:logs\/)?ab-plan/i.test(text) ||
    /(?:本轮|本批次?)(?:仅|只)(?:执行|运行|完成|跑)(?:了)?\s*\d+\s*(?:个|组|款)?\s*A\/B/i.test(text);
}

export function blockerEvidenceCandidates(evidence) {
  const raw = [];
  if (typeof evidence === 'string') raw.push(evidence);
  else if (Array.isArray(evidence)) for (const item of evidence) if (typeof item === 'string') raw.push(item);
  const out = [];
  for (const chunk of raw) {
    for (const part of chunk.split(/\s*[,;、]\s*/)) {
      const trimmed = part.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

export function blockerEvidenceExists(entry, options = {}) {
  const row = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {};
  const candidates = blockerEvidenceCandidates(row.evidence);
  if (!candidates.length) return false;
  const root = typeof options.root === 'string' ? options.root.trim() : '';
  if (!root || options.checkEvidence === false) return true;
  return candidates.some(candidate => {
    try {
      const expanded = candidate.startsWith('~/') ? path.join(os.homedir(), candidate.slice(2)) : candidate;
      const abs = path.isAbsolute(expanded) ? expanded : path.resolve(root, expanded);
      return fs.existsSync(abs);
    } catch { return false; }
  });
}

export function classifyBlocker(entry, options = {}) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { hardware: false, kind: 'unknown', code: 'invalid_entry', reason: 'blocker 不是对象，按软件缺口重新入队。' };
  }
  const reason = typeof entry.reason === 'string' ? entry.reason.trim() : '';
  const rawKind = typeof entry.kind === 'string' ? entry.kind.trim() : '';
  const kind = rawKind.toLowerCase().replace(/[-\s]+/g, '_');
  if (kind === 'coverage_gap' || isCoverageGap(reason)) {
    return { hardware: false, kind: 'coverage_gap', code: 'coverage_gap', reason: '覆盖缺口/批量未测不是硬件限制，必须补测或补实现后重新入队。' };
  }
  if (kind && SOFTWARE_BLOCKER_KINDS.includes(kind)) {
    return { hardware: false, kind, code: 'software_kind', reason: 'blocker kind 为软件类（' + kind + '），必须重新入队处理。' };
  }
  if (!reason) {
    return { hardware: false, kind: kind || 'unknown', code: 'missing_reason', reason: '缺少 blocker 原因，不能作为硬件限制。' };
  }
  const candidates = blockerEvidenceCandidates(entry.evidence);
  if (!candidates.length) {
    return { hardware: false, kind: kind || 'unknown', code: 'missing_evidence', reason: '缺少可回查的 evidence 路径，不能作为硬件限制。' };
  }
  if (!blockerEvidenceExists(entry, options)) {
    return { hardware: false, kind: kind || 'unknown', code: 'evidence_missing', reason: 'evidence 路径不存在（' + candidates.join('、') + '），不能作为硬件限制。' };
  }
  if (SOFTWARE_INCOMPLETE_RE.test(reason)) {
    return { hardware: false, kind: kind || 'software', code: 'software_incomplete', reason: '原因含占位/残余/部分/未完成/待重写等软件语义，属于可修复缺口，必须重新入队。' };
  }
  if (kind) {
    if (HARDWARE_BLOCKER_KINDS.includes(kind)) {
      return { hardware: true, kind, code: 'hardware_blocked', reason: '结构化硬件 blocker（kind=' + kind + '），证据路径可回查。' };
    }
    return { hardware: false, kind, code: 'unknown_kind', reason: '未识别的 blocker kind（' + kind + '），不能作为硬件限制。' };
  }
  if (!HARDWARE_REASON_RE.test(reason)) {
    return { hardware: false, kind: 'software', code: 'software_incomplete', reason: '原因未命中硬件缺失语义，按软件缺口重新入队。' };
  }
  return { hardware: true, kind: 'hardware_missing', code: 'hardware_blocked', reason: '历史数据命中硬件缺失语义且证据可回查，按硬件限制隔离。' };
}

export function isHardwareBlocker(entry, options = {}) {
  return classifyBlocker(entry, options).hardware;
}
