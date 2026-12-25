# Review P0-3 probe static audit + T1 generation contract

Date: 2026-12-24. Scope: executor-side part of review `D21X-38-REVIEW-ddceb7c.md` P0 item 3
(`out->events` counted API calls instead of real completion events) and the T1 work-order
generation semantics. No SDK C sources, `.hm2b` state, builds or flashes were touched here.

## Files changed

- `assets/driver-batch/probes.mjs` — lightweight event-source/readback taint audit in
  `auditCallbackPair` (plus helpers and `PROBE_EVENT_CONTRACT`); default measure text now
  requires a real observed completion event.
- `assets/driver-batch/plan.mjs` — T1 `measurements` rewritten to require real completion
  events; every default `measure` appends the shared contract (same inputs / same-semantic
  hardware state / four validation cases); generated work-order text now spells out accepted
  event sources, rejected patterns and the negative/positive cases.
- `tests/review-probe-audit.test.ts` (new) — embeds the 12 current WSL snapshot callbacks,
  accepted event-based exemplars, rejected variants, the four DSH sampling/judgment cases and
  the generated measure/work-order contract.
- `docs/REVIEW-FIX-PROBES.md` (this file).

`assets/driver-batch/verify.mjs`, `assets/drvport/*`, `t3.mjs`, `tests/driver-loop.test.ts`
and WSL SDK sources are owned by other teammates and were not modified. No commit was made.

## Static audit rules (probes.mjs)

The audit is a deliberately small, conservative data-flow pass over each DSH callback:
it classifies call sites, parses local declarations/initializers/assignments, address-taken
output parameters and file-scope statics, then taints the expressions assigned to
`out->events` and `out->readback`. Existing checks are kept: callback presence, `int fn(struct
dsh_sample *out)` signature, normalized-equal bodies, and "same API only".

### `out->events` is accepted only when rooted in an observed source

1. **ISR/helper / volatile counter** — a file-scope `static volatile` or `_Atomic` variable, or
   a file-scope variable incremented/self-assigned by another function in the same file
   (rx-indicate/ISR callback helper). Resetting it to 0 before arming is fine. Incrementing
   that global **inside `probe_original`/`probe_native` itself** is treated as laundering and
   rejected as an accumulator.
2. **Event getter** — a non-action call whose name contains event vocabulary: `count/cnt/
   counter`, `complete/completed/completion`, `event/evt`, `irq/isr/interrupt`, `vsync/vblank`,
   `status/stat`, `flag/flags`, `done`, `tick/ticks`, `timeleft/remain/delta/elapsed`,
   `overflow`, `edge/pulse`, `frame`, `read/recv/receive` (e.g.
   `aic_display_native_get_vsync_count()`, `aic_audio_native_tx_complete_count()`,
   `aic_i2s_native_rx_done_count()`, `aic_uart_native_read(...)`).
3. **Hardware read** — `readl/readw/readb/readq`, `read_reg*`/`*_reg_read`/`mmio_read*`, or a
   non-action `hal_*` register read (e.g. `readl(WRI_RST_FLAG) & 0x7u`).
4. **API output parameter / API-filled snapshot** — an address-taken local filled by a
   non-`memset` API call (`uint32_t count = 0; api_get_stats(&count); out->events = count;`),
   or a field of an API-filled snapshot / call-returned struct/handle whose leaf name is
   event-like (`.rx_count`, `.irq_status`, `.status`, `.flags`, `.done`).
5. **Measured delta** of the above, e.g. `start = ...get_timeleft(); ...; out->events =
   start - end;` or `aic_display_native_get_vsync_count()` before/after `wait_for_vsync()`.
   Constants/guards (e.g. `ret == 0 ? readl(REG) : 0`) may be mixed in.

### `out->events` is rejected for

- local numeric accumulators incremented on API success: `unsigned long done = 0; ... done++;
  ... out->events = done;` (also `completed`, `reads`, `done += 1`, `done = done + 1`, fixed
  `done == 2/3/4` loops) — even if the final number is made to match on both sides;
- API return/status values: `out->events = ret;`, `out->events = (unsigned long)ret;`,
  `out->events = (unsigned long)api_call(...)` unless the call is one of the accepted event
  getters above (e.g. a status-returning `..._get_config(..., &cfg)` is rejected);
- non-event configuration/status snapshot fields (`cfg.baud_rate`, `geo.bytes_per_sector`);
- a file-scope volatile counter incremented directly inside the probe callback;
- a real counter mixed with a local accumulator;
- compile-time constants / casts of constants.

### `out->readback` rules

Accepted: hardware register reads (`readl`, `hal_*` register read, `*_read_reg*`), locals
assigned from value/read/getter calls, address-taken output parameters and API-filled struct
fields (`&version`, `&cfg`, `&prop`, `&info`), struct/handle fields reached through a
call-returned or output-parameter snapshot (e.g. `stats.baud`, `handle->status`), and fields
assigned from a measured expression in the callback.

Rejected: constants / casts of constants (`readback 仅回填常量`), uninitialized or never-written
locals (`readback 引用未初始化/未写入的本地变量`), API return status codes or bare handles
(`readback 仅来自 API 返回值/状态码或句柄`), local accumulators, and static register
base/address metadata fields (`reg_base`, `base`, `addr`, `paddr`, `phys_addr`, `iobase`, …)
which are not measurements. Parenthesized/casted output-parameter values and register reads
inside call arguments are unaffected.

## Snapshot audit result (review snapshot `ddceb7c` WSL `bsp/examples`)

Every current T1 DSH callback pair is now rejected at plan/registration time:

| driver | verdict | reason |
| --- | --- | --- |
| audio, cap, display, ge, i2s, pwm, sdmc, uart, ve, wdt, wri | rejected | both sides: `events 来自本地累加器/回调内自增计数（按 API 调用次数或返回值累加），不是真实完成事件`; their readbacks are measured values and are not flagged |
| mtop | rejected | its volatile ISR counter `g_mtop_dsh_events` is accepted as a real event source; both sides are rejected for `readback 仅回填静态寄存器基址/地址字段，不是实测值` (`reg_base` instead of the monitor enable/status register) |

The 11 count-based readbacks (out-params, API-filled structs, `readl`/`hal_cap_reg2`) audit clean,
confirming the readback rule does not over-reject. The audit was also checked against plausible
fixed patterns for all 12 drivers (volatile ISR counters, `get_vsync_count`,
`tx_complete_count`/`rx_done_count`, `get_timeleft` output params and deltas, `readl` flag bits,
`read` return counts, snapshot count fields) — all accepted.

## Generation contract (plan.mjs / probes.mjs)

`PROBE_EVENT_CONTRACT` is exported from `probes.mjs` and appended to every default T1
`measure` (`measurements[driver]` or `DEFAULT_MEASURE`), so every generated work order states:

- 两侧使用相同输入与同语义硬件状态；
- `out->events` 必须是实际观测到的真实完成事件（硬件完成/中断/状态事件）计数，禁止用 API 调用
  成功次数、返回值或本地累加器代替；
- `out->readback` 必须是同语义实测值，不得是调用状态码、常量或寄存器基址；
- 须验证：无事件（`DSH_EVENT` 为 0 或缺失）→失败；两侧事件数不同→L3 FAIL；回读错误
  （`DSH_FAIL` 或 L2 快照不一致）→L2 FAIL；真实成功且两侧 readback 与 events 均一致→PASS。

Per-driver measure descriptions were rewritten from "统计…" to explicit observed events (e.g.
ge: 离屏填充+像素校验+GE 作业完成中断; uart: 内部环回一个字节+RX 完成事件; wdt: 真实计数器
递减; wri: 真实启动事件; mtop: 真实监控使能/状态位). The macro work-order block now lists the
accepted event sources, forbids `done++/completed++/固定 2 次读` accumulators, requires the four
validation cases, and documents that L3 requires equal event counts `> 0`; the explicit
registration audit text describes the same event-source/readback rules. Registration schema was
not changed.

## Tests and results

- `pnpm exec vitest run tests/review-probe-audit.test.ts --configLoader runner` → 5/5 passed:
  - 12 snapshot callbacks rejected (11 accumulators + mtop `reg_base` readback);
  - 5 event-based exemplar pairs accepted (volatile ISR helper counter, `*_count` getter,
    `readl`/`hal_*` register read, API snapshot field + output-param count, measured timeleft
    delta);
  - 10 rejected variants assert the exact messages (laundered volatile counter, API return cast,
    direct status call, config snapshot field, constant readback, uninitialized readback, API
    status readback, base-address readback, mixed real+accumulator, constant events);
  - `sampleProbe` four cases: no event (`DSH_EVENT 0` / missing) rejected; differing event counts
    → L3 FAIL while L2 PASS; `DSH_FAIL` rejected and readback mismatch → L2 FAIL; real success →
    L2/L3 PASS with identical snapshots;
  - all 17 T1 default measures and generated `logs/ab-plan/ge.md`/`uart.md` contain the contract
    and four validation cases.
- `pnpm exec vitest run tests/driver-loop.test.ts tests/driver-probes.test.ts tests/review-probe-audit.test.ts --configLoader runner`
  → 3 files / 31 tests passed (driver-loop 9/9, driver-probes 17/17, review 5/5). No existing
  test fixture needed changing. An intermediate parser bug (call-initialized locals such as
  `int v = read_native_dma_orig_reg();` were skipped) briefly caused driver-loop false positives;
  it was fixed before this run and `tests/driver-loop.test.ts` was left untouched.
- `pnpm run typecheck` → passed (exit 0, no diagnostics).

## Remaining weaknesses / notes

- The audit is static heuristics, not a C compiler. It cannot prove that a getter/register bit
  really represents the plan's completion event, nor that A/B use same-semantic hardware state;
  those remain runtime/review obligations (four cases + L2/L3 gates). A misleadingly named getter
  (e.g. `*_count` that returns an API status) could pass static audit; runtime `DSH_EVENT > 0`
  and L3 still apply.
- Event-source names are heuristic: a legitimately real event getter with an unusual name
  (no event vocabulary) would be rejected and need a rename or use of a register/volatile
  counter. `ACTION_TOKENS` priority handles getter names like `get_open_count` (getter wins)
  but `wait_for_vsync()` itself is treated as a status call (its count is 0), so use
  `get_vsync_count()`/a delta.
- A non-volatile `extern` counter declared in a header and incremented in another translation
  unit is not in the parsed file scope; name it event-like or declare it `volatile` in the test
  file. A directly called same-file helper that increments a counter is indistinguishable from
  an ISR/indirect callback helper and would be accepted as an event source; only direct
  increments inside the probe callback are rejected.
- Struct field access is tracked at one level of base (`base.field`/`base->field` chains leaf
  only); unusual computed event expressions (e.g. `events = table[idx]`) are not modeled and
  would be rejected as non-measured.
- `measure` text for explicitly registered probes is caller-provided; the contract is enforced
  for the default T1 generation path, not for arbitrary custom `measure` overrides.
- Legacy regex entries (5 drivers) are unchanged and not covered by this callback audit.
- Fixed callbacks from `t1-callbacks` were not yet present in the WSL SDK at the time of this
  snapshot audit; re-run `driver-port --prepare` after they land and add any new getter names
  that the audit rejects to the event vocabulary if they are genuine observed events.
