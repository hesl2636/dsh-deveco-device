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
  const defaultMeasure = options.defaultMeasure ?? '只读设备状态，读回稳定字段，统计一次完成事件';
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
    functions.set(name, { name, prefix, params: m[2], body, normalized: normalizeCode(body) });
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

function auditCallbackPair(probe, callbacks, functions, protocol) {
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
      const rb = fieldAssignments(f.body, 'readback');
      const ev = fieldAssignments(f.body, 'events');
      if (!fieldIsWritten(f.body, 'readback')) issues.push('回调 ' + fn + ' 未写入 out->readback');
      else if (rb.length && rb.every(e => isConstExpr(e, f.body))) issues.push('回调 ' + fn + ' 的 readback 仅回填常量');
      if (!fieldIsWritten(f.body, 'events')) issues.push('回调 ' + fn + ' 未写入 out->events');
      else if (ev.length && ev.every(e => isConstExpr(e, f.body))) issues.push('回调 ' + fn + ' 的 events 仅回填常量');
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
  const functions = parseCFunctions(source);
  const hasDshOutput = /\bdsh_measure\s*\(/.test(source) || macros.size > 0;
  for (const probe of probes) {
    const protocol = probe.protocol ?? 'dsh';
    let callbacks = null;
    if (probe.a_callback && probe.b_callback) callbacks = [probe.a_callback, probe.b_callback];
    else if (macros.has(probe.name)) callbacks = [macros.get(probe.name).a, macros.get(probe.name).b];
    else if (probe.name === driver && protocol === 'dsh' && sourceKind !== 'explicit') callbacks = ['probe_original', 'probe_native'];
    const local = [];
    if (callbacks) {
      local.push(...auditCallbackPair(probe, callbacks, functions, protocol));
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
