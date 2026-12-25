import fs from 'node:fs';
import { check, exists, local, read, sha, write } from './common.mjs';

import { createHash } from 'node:crypto';

// Reuse reviewed C0 bindings and C2 ports only when the vendor translation
// unit matches. Normalise line endings so WSL/Windows checkouts agree.
// Unknown SDK revisions and user-authored implementations stay with DSH.
const profiles = {
  wri: { vendor: 'a6c6c360ee494302eb84f2f05ea110526f715b8cfde0ab025c22c6c2316c6397' },
  ve: { vendor: '3b5ac29089af26f6d9060cafca266512551b6a772c249aa9036fd0e6b868ef8b' },
  i2s: { vendor: 'b982226047d2008519c433554db3a4e771a129acc8888d3b2471fa77ac230e07',
    earlier: 'a198835742446ae0524b1f065618ba14b0ec55c4dfcb8caf6ff285d43dfc7bfc' },
  sdmc: { vendor: 'b5103b8b18b6b80363789dcd1262cb9ff954ec509f2476dfa6a289c311dcf2d8',
    earlier: '3c8f11b432deaace9950d4053e9ecafa9e7914ae82c24a5b7795eed97c493c3a' },
};
const digest = text => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
const asset = name => fs.readFileSync(new URL('./' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const get = p => exists(p) ? read(p) : '';
const template = n => asset('probe-' + n + '.h');
const oldProbes = {
  ve: [/\/\* VE A\/B probe: HONEST-BLOCKED/, /ve_irq_event_count/, /IOC_VE_PUT_CLIENT/],
  wri: [/\/\* WRI A\/B read-only latch check/, /wri_flag_event_count/, /readl\(\s*WRI_RST_FLAG/],
  i2s: [/\/\* I2S A\/B probe: silent playback/, /aic_i2c_native_bus_find/, /aic_i2s_native_start/],
  sdmc: [/\/\* SDMC A\/B read-only probe/, /sdmc_probe_card_present/, /AIC_SDMC_NATIVE_SEND_STATUS/],
};

function supported(plan, row, cfg, header, native) {
  const n = row.driver;
  const base = plan.sdk + '/bsp/artinchip/';
  const has = name => cfg.split(/\r?\n/).includes('CONFIG_' + name + '=y');
  if (!native || !header || !has('AIC_' + n.toUpperCase() + '_DRV')) return null;
  switch (n) {
    case 'wri':
      if (header.includes('aic_wri_native_get_reboot_reason') &&
          get(base + 'include/hal/hal_wri.h').includes('aic_wr_type_get') &&
          /INIT_ENV_EXPORT\s*\(\s*drv_wri_init/.test(native)) return '';
      break;
    case 've': {
      const mpp = plan.sdk + '/packages/artinchip/mpp/';
      if (has('LPKG_MPP') && has('AIC_USING_VE') && header.includes('aic_ve_native_control') &&
          get(mpp + 've/common/ve.c').includes('g_ve_ref') &&
          get(mpp + 've/decoder/jpeg/jpeg_hal.c').includes('ve_wait(&status)') &&
          get(mpp + 've/decoder/jpeg/mjpeg_decoder.c').includes('create_jpeg_decoder')) return '';
      break;
    }
    case 'sdmc': {
      const ids = [...cfg.matchAll(/^CONFIG_AIC_SDMC(\d+)_IS_SDIO=y$/gm)];
      const driver = get(row.orig);
      const irq = get(base + 'sys/d21x/aic_drv_irq.c');
      if (ids.length !== 1 || !has('AIC_USING_SDMC' + ids[0][1]) ||
          !/^CONFIG_PRJ_CHIP="d21x"$/m.test(cfg) ||
          !/struct\s+aic_sdmc\s*\{\s*struct\s+rt_mmcsd_host\s*\*\s*rthost\s*;/.test(driver) ||
          !/aicos_request_irq\(\s*host->irq,\s*aic_sdmc_irq,\s*0,\s*NULL,\s*host\s*\)/.test(driver) ||
          !irq.includes('g_irqvector[irq_num] = irq_handler') || !irq.includes('g_irqdata[irq_num] = data') ||
          !header.includes('AIC_SDMC_NATIVE_RESP_R5') || !native.includes('SDMC_INT_CMD_DONE') || !native.includes('aic_sdmc_native_cmd52_done_count(')) break;
      return '#define DSH_SDIO_INDEX ' + ids[0][1] + '\n#define DSH_SDIO_BASE SDMC' + ids[0][1] + '_BASE\n#define DSH_SDIO_IRQ SDMC' + ids[0][1] + '_IRQn\n';
    }
    case 'i2s':
      if (has('AIC_USING_I2S0') && header.includes('aic_i2s_native_rx_done_count') &&
          ['g_aic_i2s_native_inited','aic_i2s_native_callback','aic_i2s_native_check_index',
           'struct aic_i2s_native_sound','snd_dev[','tx_complete_cb','rx_done_cb','replay_queue_len','callback_arg']
            .every(id => native.includes(id))) return '';
  }
  return null;
}

function replaceProbe(row, src, snippet) {
  const n = row.driver;
  const body = '\n/* DSH measured ' + n + ' v1 */\n' + snippet;
  if (!src.trim()) {
    return '#include <rtconfig.h>\n#include "aic_drv_dsh_ab_native.h"\n' + body +
      '\nstatic int test_' + n + '_native(int argc, char **argv)\n' +
      '{ (void)argc; (void)argv; return dsh_measure("' + n + '", probe_native); }\n' +
      'MSH_CMD_EXPORT(test_' + n + '_native, Native driver measurement);\n';
  }
  if (src.includes('/* DSH measured ') || !src.includes('aic_drv_dsh_ab_native.h')) return null;
  if (!/\b(?:probe_original|probe_native|DSH_AB_EXPORT)\s*\(/.test(src)) return src + body;
  // Replace only a known non-measuring generated section; preserve all CLIs,
  // unrelated scenarios and user-authored alternatives.
  const [marker, ...signatures] = oldProbes[n];
  const start = src.search(marker);
  const end = new RegExp('DSH_AB_EXPORT\\(\\s*' + n + '\\s*,\\s*probe_original\\s*,\\s*probe_native\\s*\\);').exec(src);
  if (start < 0 || !end || end.index <= start) return null;
  const old = src.slice(start, end.index);
  if (old.includes('DSH_AB_EXPORT(') || !signatures.every(rx => rx.test(old))) return null;
  return src.slice(0, start) + body + src.slice(end.index + end[0].length);
}

export function installMeasuredProbes(ctx, plan) {
  const cfg = get(plan.sdk + '/.config');
  const installed = [];
  for (const row of plan.rows) {
    const n = row.driver;
    if (!Object.hasOwn(profiles, n) || row.layer !== 'T1' || !row.registration?.requiresExportMacro ||
        row.test !== plan.sdk + '/bsp/examples/test-' + n + '/test_' + n + '_native.c') continue;
    const changes = [];
    const headerFile = plan.sdk + '/bsp/artinchip/include/drv/aic_drv_' + n + '_native.h';
    if (!row.files.includes(headerFile) || !exists(row.orig) || !row.native) continue;
    const originalHeader = get(headerFile);
    const existing = get(row.native);
    let header = originalHeader;
    let native = existing;
    const profile = profiles[n];
    if (digest(get(row.orig)) === profile.vendor && /^CONFIG_PRJ_CHIP="d21x"$/m.test(cfg)) {
      const api = asset('port-' + n + '.h');
      if (!header && (!native || row.wave === 'C0')) {
        header = api;
        changes.push([headerFile, originalHeader, header]);
      }
      if (row.wave === 'C2' && row.native === plan.sdk + '/bsp/artinchip/drv/' + n + '/drv_' + n + '_native.c' &&
          digest(header) === digest(api) && (!native || digest(native) === profile.earlier)) {
        native = asset('port-' + n + '.c');
        if (n === 'i2s') native += '\n' + template('i2s-driver');
        changes.push([row.native, existing, native]);
      }
    }
    const prefix = supported(plan, row, cfg, header, native);
    if (prefix === null) continue;
    const src = get(row.test);
    const next = replaceProbe(row, src, prefix + template(n));
    if (!next) continue;
    if (n === 'i2s' && !native.includes('aic_i2s_native_loop_acquire(')) continue;
    changes.push([row.test, src, next]);
    for (const [file, before, after] of changes) {
      ctx.ensureActive();
      if (exists(file)) {
        local(fs.realpathSync(file));
        check(read(file) === before, '探针文件已变动 ' + file);
        write(ctx.dir + '/previous/' + sha(file) + '-' + file.split('/').pop(), before);
      }
      write(file, after);
    }
    installed.push(n);
  }
  if (installed.length) console.log('已生成真实测量回调，继续静态审查和增量编译 ' + installed.join('、'));
  return installed;
}
