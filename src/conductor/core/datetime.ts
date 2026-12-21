/**
 * 北京时间戳格式化（台账 / graph.json / agent-trace 共用一份实现）
 *
 * 纯函数、无外部依赖：dag 与 persist 都要用，独立成模块避免反向依赖或两处实现漂移。
 */

/** 北京时间相对 UTC 的毫秒偏移（UTC+8）。仅作 ICU 无 sv-SE 数据时的兜底，避免在格式化逻辑里散落裸数字。适用于 1991 年后的时间戳（中国夏令时已于 1991 年终止）。 */
const BEIJING_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * 格式化为北京时间 yyyy-mm-dd hh:mm:ss（24 小时，东八区 UTC+8）
 *
 * 优先用 ICU 的 sv-SE 本地化输出；运行时缺少该 locale/时区数据（如 small-icu 会抛 RangeError）
 * 或输出格式不符时，回退到 UTC+8 手工拼接。
 */
export function formatDateTime(d: Date = new Date()): string {
  try {
    const s = d.toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai', hourCycle: 'h23' });
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
      return s;
    }
  } catch {
    // 无 ICU 时区数据（small-icu）→ 走下方 UTC+8 兜底
  }
  const bj = new Date(d.getTime() + BEIJING_UTC_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}:${pad(bj.getUTCSeconds())}`;
}
