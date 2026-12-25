import { check, exists, hardwareBlockers, read, sha, write } from './common.mjs';

// D21x full runs have a migration target independent of board scenario coverage.
// Explicit small --drivers batches keep their own scope.
export const fullMigration = plan => plan.rows.length === 38;

const text = file => file && exists(file) ? read(file) : '';
const code = file => text(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
const enabled = (cfg, name) => cfg.split(/\r?\n/).includes('CONFIG_' + name + '=y');

export const recovery = {
  ve: '检查 packages/artinchip/mpp/ve/decoder 和 mpp_decoder.h。用相同内存 JPEG 单帧分别驱动原版与 native 路径，核实 MPP 底层客户端绑定，等待解码完成并比对帧宽或像素。仅 GET/PUT 不会触发完成中断。',
  wri: '核对 drv_wri_init 和 hal_wri.c。首次清除 W1C 前锁存本次启动的原始标志，绑定启动日志，在两侧独立读取并核对解码原因与实际事件位。禁止在探针内重复 init、清标志或重启。',
  cap: '解析本板 pinmux.c 和生效 .config。对冲突通道派生隔离配置，核对 PHY 复位脚和控制台，接入可控脉冲后比较边沿回调和脉宽。通道未配置或仅 open 成功不构成验收。',
  sdmc: '先确认 SDMC 主机模式。SDIO 路径用同一主机、同一安全只读命令和有效地址，核对两侧响应及实际 CMD_DONE 状态。隔离在用 Wi-Fi，禁止以块设备是否存在或全局 IRQ 增量判定命令完成。',
  i2s: '优先实现有界的控制器内部环回。原版与 native 各走自己的 DMA 入口，核对相同样本及 RX 完成回调。codec 播放单列，按配置查总线并确保 codec 先注册。禁止未初始化访问。',
  spi: '核对 BUS_SPI 实例和引脚，保留实际总线驱动及初始化。无对端只限制板测，help 不能代替独立 mini-native 启动链。',
  spinor: '核对板型、片选和启动介质。禁止将 NAND 的 JEDEC 响应当作 NOR，T3 需独立启动链。',
  dce: '检查当前 SoC 的 Kconfig.chip、aic_soc.h 和 CE 编译分支。无 DCE 时保留 SDK 限制，禁止占位实现。',
};

export function dependencies(sdk, driver) {
  const paths = {
    ve: ['packages/artinchip/mpp/include/mpp_decoder.h', 'packages/artinchip/mpp/ve/decoder/jpeg/jpeg_hal.c'],
    wri: ['bsp/artinchip/hal/wri/hal_wri.c'],
    i2s: ['bsp/artinchip/aic_native_init.c', 'bsp/peripheral/codec/tlv320aic3101/tlv320aic3101.c',
      'bsp/examples/test-audio/test_i2s_loopback.c'],
    dce: ['bsp/artinchip/sys/d21x/Kconfig.chip', 'bsp/artinchip/sys/d21x/include/aic_soc.h',
      'bsp/artinchip/sys/d12x/Kconfig.chip', 'bsp/artinchip/sys/d12x/include/aic_soc.h', 'bsp/artinchip/drv/ce/drv_ce.c'],
  };
  return (paths[driver] ?? []).map(p => sdk + '/' + p);
}

function codecOrderConflict(row, cfg, init, codec) {
  return enabled(cfg, 'AIC_I2S_CODEC_TLV320') &&
    /AIC_NATIVE_INTEGRATOR\(\s*i2s\s*,/.test(code(init)) &&
    /INIT_DEVICE_EXPORT\s*\(\s*rt_hw_tlv320_init/.test(code(codec)) &&
    /\bregister_codec\b/.test(code(row.native));
}

// Detect known non-measuring implementations in the actual SDK, not arbitrary
// words in a blocker note. These checks supplement the generic probe auditor.
function recoveryIssue(plan, row, cfg) {
  const { driver, test, orig, native } = row;
  const [first, second] = dependencies(plan.sdk, driver);
  const source = code(test);
  const start = source.search(/\bint\s+probe_(original|native)\s*\(/);
  const probes = start < 0 ? '' : source.slice(start);
  const problem = message => message + '。' + recovery[driver];
  if (driver === 've') {
    if (/IOC_VE_GET_CLIENT/.test(probes) && /IOC_VE_PUT_CLIENT/.test(probes) &&
        /ve_irq_event_count/.test(probes) && !/(?:decode|submit|start|run_frame)\w*\s*\(/i.test(probes)) {
      return problem('VE 空闲客户端操作未提交帧');
    }
  }
  if (driver === 'wri') {
    const clears = /\baic_clr_reboot_reason\s*\(/.test(code(orig)) && /WRI_RST_FLAG/.test(code(first));
    if (clears && /wri_flag_event_count\s*\(/.test(probes) && /readl\s*\(\s*WRI_RST_FLAG/.test(source)) {
      return problem('启动时已读取并清除复位标志');
    }
  }
  if (driver === 'sdmc' && /CONFIG_AIC_SDMC\d+_IS_SDIO=y/.test(cfg)) {
    if (/sdmc_probe_card_present\s*\(/.test(probes) && /rt_device_read\s*\(/.test(probes) &&
        /aic_sdmc_native_send_cmd\s*\(/.test(probes)) return problem('SDIO 两侧分别读卡块与发送命令，测试语义不一致');
    if (/sdmc_irq_event_count/.test(probes) && /SEND_STATUS/.test(probes) &&
        /SDMC_INT_CMD_DONE/.test(code(native))) return problem('轮询命令完成不能用全局中断增量代替');
  }
  if (driver === 'i2s') {
    if (codecOrderConflict(row, cfg, first, second)) {
      return problem('I2S 与依赖的 TLV320 同级初始化，改用 AIC_NATIVE_INTEGRATOR_LEVEL(i2s, aic_i2s_native_init, 4) 并核对链接顺序');
    }
    const bus = /CONFIG_AIC_I2S_CODEC_TLV320_I2C="i2c(\d+)"/.exec(cfg)?.[1];
    if (bus && !enabled(cfg, 'AIC_USING_I2C' + bus) && /aic_i2c_native_bus_find\s*\(\s*"i2c\d+"/.test(probes)) {
      return problem('探针硬编码并依赖未启用的 codec 总线');
    }
  }
  return null;
}

// A limitation on one operation is not sufficient to skip a different,
// available operation. Re-check the active SDK every time, including resume.
function superseded(plan, row, limit, cfg) {
  const [first, second, loopback] = dependencies(plan.sdk, row.driver);
  const reason = limit.reason;
  switch (row.driver) {
    case 've':
      return limit.kind === 'unsupported_in_sdk' && (/\bmpp_decoder_decode\s*\(/.test(code(first)) || /\bve_wait\s*\(/.test(code(second)));
    case 'wri':
      return limit.kind === 'unsupported_in_sdk' && /\baic_clr_reboot_reason\s*\(/.test(code(row.orig)) && /WRI_RST_FLAG/.test(code(first));
    case 'sdmc':
      return /CONFIG_AIC_SDMC\d+_IS_SDIO=y/.test(cfg) && /SD\s*卡|块设备|sdcard|block device/i.test(reason) &&
        !/CMD_DONE|命令超时|未接入|无响应/i.test(reason);
    case 'i2s':
      return /codec|TLV320|I2C\d/i.test(reason) && !/环回|loopback/i.test(reason) &&
        /hal_i2s_enable_loopback\s*\(/.test(code(loopback));
    case 'spi':
      return /CONFIG_AIC_QSPI\d+_BUS_SPI=y/.test(cfg) && /BUS_SPI/.test(reason) && !/无对端|未连接/.test(reason);
    case 'cap':
      return /CONFIG_AIC_USING_CAP|通道未配置/.test(reason) && !/pulse|脉冲|未焊|未连接|无输入/i.test(reason);
    default: return false;
  }
}

// The only wiring edited automatically is this exact generated wrapper.
// Keep the previous file and leave custom initializers to the author queue.
export function repairGeneratedInit(ctx, plan) {
  const row = plan.rows.find(r => r.driver === 'i2s');
  if (!row) return;
  const [file, codec] = dependencies(plan.sdk, row.driver);
  const original = text(file);
  const match = /^([ \t]*)AIC_NATIVE_INTEGRATOR\(\s*i2s\s*,\s*aic_i2s_native_init\s*\);[ \t]*$/gm;
  if (!original.includes('Generated wiring:') || original.match(match)?.length !== 1 ||
      code(file).match(match)?.length !== 1 ||
      !/#define\s+AIC_NATIVE_INTEGRATOR_LEVEL\s*\(/.test(code(file)) ||
      !/AIC_NATIVE_INTEGRATOR_LEVEL\(name,\s*initexpr,\s*3\)/.test(code(file)) ||
      !codecOrderConflict(row, text(plan.sdk + '/.config'), file, codec)) return;
  const backup = ctx.dir + '/previous/' + sha(file) + '-aic_native_init.c';
  ctx.ensureActive();
  write(backup, original);
  check(read(file) === original, '初始化文件已变动，请重新复核');
  ctx.ensureActive();
  write(file, original.replace(match, '$1AIC_NATIVE_INTEGRATOR_LEVEL(i2s, aic_i2s_native_init, 4);'));
  console.log('已将生成的 I2S 初始化排在 codec 之后。重新构建并核对 H-06 注册，原件 ' + backup);
}

export function migrationPolicy(plan, port) {
  const board = hardwareBlockers(port);
  const excluded = new Map();
  const problems = new Map();
  const reopened = new Set();
  const cfg = text(plan.sdk + '/.config');
  const full = fullMigration(plan);
  for (const row of plan.rows) {
    const name = row.driver;
    let limit = board.get(name);
    const issue = recoveryIssue(plan, row, cfg);
    if (limit && superseded(plan, row, limit, cfg)) {
      board.delete(name);
      reopened.add(name);
      limit = undefined;
    }
    if (full && name === 'dce' && !limit && /^CONFIG_PRJ_CHIP="d21x"$/m.test(cfg)) {
      const files = dependencies(plan.sdk, name);
      const [chip, soc, otherChip, otherSoc, ce] = files.map(code);
      // Require the original CE implementation and a positive comparison.
      // Missing files and a disabled menu option alone never prove absence.
      if (chip.trim() && soc.trim() && !/\bAIC_DCE_DRV\b/.test(chip) && !/\bDCE_BASE\b/.test(soc) &&
          !enabled(cfg, 'AIC_DCE_DRV') && /\bconfig\s+AIC_DCE_DRV\b/.test(otherChip) && /\bDCE_BASE\b/.test(otherSoc) &&
          /#ifdef\s+AIC_DCE_DRV\b/.test(ce) && row.orig && exists(row.orig) && !code(row.orig).trim()) {
        limit = { driver: name, kind: 'unsupported_in_sdk', evidence: [...files, row.orig, plan.sdk + '/.config'],
          reason: 'D21x 无 DCE_BASE 与 AIC_DCE_DRV，CE 的 DCE 分支仅在具备该模块的芯片启用，已对照 D12x。' };
        board.set(name, limit);
      }
    }
    if (issue) problems.set(name, issue);
    if (!limit) continue;
    if (!full) {
      if (!issue) excluded.set(name, limit);
      continue;
    }
    // Only unavailable silicon or an absent boot medium can also preclude a
    // port. Require corroborating SDK data, not just a hand-written kind.
    if (name === 'dce' && limit.kind === 'unsupported_in_sdk') {
      const [kconfig, soc] = dependencies(plan.sdk, name).map(code);
      if (kconfig.trim() && soc.trim() && !/\bconfig\s+AIC_DCE_DRV\b/.test(kconfig) &&
          !/\bDCE_BASE\b/.test(soc) && !enabled(cfg, 'AIC_DCE_DRV')) excluded.set(name, limit);
      else problems.set(name, recovery.dce);
    }
    // NOR drivers can still compile, link and register on a NAND board.
    if (name === 'spinor' && !row.orig && limit.kind === 'board_variant' && enabled(cfg, 'AIC_QSPI0_DEVICE_SPINAND') &&
        !/CONFIG_AIC_QSPI\d+_DEVICE_SPINOR=y/.test(cfg)) excluded.set(name, limit);
  }
  return { board, excluded, problems, reopened };
}

export function migrationProof(plan, rows) {
  const verified = new Set();
  for (const r of rows) {
    if (!r.hardware_blocked && r.status === 'verified' && !r.issues.length &&
        r.purity?.verdict === 'PASS' && (r.wave === 'C0' || r.hal_seq?.verdict === 'PASS')) verified.add(r.driver);
  }
  const drivers = [...new Set(plan.rows.map(r => r.driver).filter(d => verified.has(d)))];
  const unavailable = rows.filter(r => r.hardware_blocked).map(r => r.driver);
  const missing = plan.rows.map(r => r.driver).filter(n => !verified.has(n) && !unavailable.includes(n));
  if (fullMigration(plan)) check(!missing.length, '请补齐以下驱动的编译、纯度、HAL 或链接证据 ' + missing.join('、'));
  return { drivers, unavailable };
}
