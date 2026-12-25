// Full D21x builds start in an empty derived output directory. A matching
// draft, old object paths or identical command names never establish a link.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { check, execute, exists, json, local, read, sha, timestamp, write } from './common.mjs';
import { nm, outputDir, sconsCommand } from './migrate.mjs';
import { dependencies } from './migration-policy.mjs';

const measured = {
  ve: 'dsh_native_decode_frame',
  wri: '__rt_init_dsh_wri_capture_boot',
  sdmc: 'aic_sdmc_native_cmd52_done_count',
  i2s: 'aic_i2s_native_loop_acquire',
};

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function inputs(plan, output) {
  const sdk = plan.sdk;
  const files = new Set([sdk + '/.config', sdk + '/target/configs/' + path.basename(output) + '_defconfig',
    sdk + '/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h', sdk + '/bsp/artinchip/aic_native_init.c',
    sdk + '/bsp/artinchip/aic_native_dev.c', sdk + '/SConstruct']);
  for (const row of plan.rows) {
    for (const f of [row.orig, row.native, row.test, ...(row.files ?? []), ...dependencies(sdk, row.driver)]) {
      if (f) files.add(f);
    }
  }
  return digest([plan, [...files].sort().map(f => [f, exists(f) ? sha(f) : null])]);
}

// The D21x shell's version command prints __DATE__ and __TIME__ from
// kservice.c. Other objects (e.g. prebuilt NAND libraries) have their own dates.
function shellStamp(output, elf) {
  const object = output + '/kernel/rt-thread/src/kservice.o';
  if (!exists(object)) return null;
  const body = fs.readFileSync(object).toString('latin1');
  if (!body.includes('Built on %s %s')) return null;
  const date = /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [ \d]\d \d{4}\x00/.exec(body)?.[0];
  const time = /\b\d\d:\d\d:\d\d\x00/.exec(body)?.[0];
  const binary = fs.readFileSync(elf);
  check(date && time && binary.includes(date) && binary.includes(time), '无法在 ELF 中确认本轮 version 构建戳');
  return date.slice(0, -1) + ' ' + time.slice(0, -1);
}

export function verifyBurn(record, burn) {
  check(burn.image === record.image && burn.image_sha256 === record.sha256, '请重新烧录本轮 relink.json 指定的镜像');
  if (!record.boot_version || burn.shell_probe?.bytes === 0) return;
  const normalize = value => String(value).trim().replace(/\s+/g, ' ');
  check(normalize(burn.boot_version) === normalize(record.boot_version) &&
    exists(burn.boot_log) && normalize(read(burn.boot_log)).includes(normalize(record.boot_version)),
    '板端 version 与本轮 ELF 不一致，须重新加载并烧录 ' + record.image + '，预期 ' + record.boot_version);
}

function checkSymbols(plan, elf) {
  const probes = plan.rows.filter(row => measured[row.driver] && exists(row.test) && read(row.test).includes('DSH measured'));
  if (!probes.length) return [];
  const symbols = new Set(nm(plan.sdk, elf, false).split(/\r?\n/).flatMap(line =>
    /\s[TtRrDd]\s+(\S+)$/.exec(line)?.[1] ?? []));
  const linked = [];
  for (const row of probes) {
    const name = measured[row.driver];
    check(symbols.has(name), row.driver + ' 新探针未进入最终 ELF，缺 ' + name + '，核对驱动及 test 的编译开关后重建');
    linked.push(name);
  }
  return linked;
}

const artifactKeys = { elf: 'elf_sha256', map: 'map_sha256', image: 'sha256', config: 'config_sha256' };

function layout(ctx, plan) {
  const output = outputDir(plan.sdk);
  check(output && /^d21x_[\w.-]*native[\w.-]*$/.test(path.basename(output)), '先应用本轮 D21x native 派生配置再整机编译');
  const parent = path.resolve(plan.sdk, 'output');
  check(path.dirname(path.resolve(output)) === parent && fs.realpathSync(parent) === parent &&
    (!fs.existsSync(output) || fs.lstatSync(output).isDirectory()), '拒绝操作重定向的 SDK 输出目录');
  return { output, receipt: ctx.dir + '/build/relink.json' };
}

function matches(ctx, plan, output, record) {
  return record?.run_id === ctx.id && record.inputs === inputs(plan, output) &&
    record.compile_log === ctx.dir + '/build/scons.log' && exists(record.compile_log) &&
    sha(record.compile_log) === record.log_sha256 && exists(record.nm) && sha(record.nm) === record.nm_sha256 &&
    Object.entries(artifactKeys).every(([key, hash]) => {
      const file = record[key];
      return file && local(file).startsWith(output + '/') && exists(file) && sha(file) === record[hash];
    }) && record.boot_version === shellStamp(output, record.elf);
}

export function ensureLinked(ctx, plan) {
  ctx.ensureActive();
  const { output, receipt } = layout(ctx, plan);
  const previous = json(receipt, null);
  if (matches(ctx, plan, output, previous)) return previous;
  const source = inputs(plan, output);
  const root = ctx.dir + '/build';
  fs.mkdirSync(root, { recursive: true });
  const backup = fs.mkdtempSync(root + '/previous-');
  const compile_log = root + '/scons.log';
  // Preserve existing outputs and logs even on failure. Never touch the
  // bootloader, baseline, product configuration or adjacent projects.
  for (const file of [output, output + '.sconsign.dblite', receipt, compile_log]) {
    if (fs.existsSync(file)) fs.renameSync(file, backup + '/' + path.basename(file));
  }
  const spec = sconsCommand(plan.sdk);
  const fd = fs.openSync(compile_log, 'wx');
  try {
    execute(spec.program, [...spec.prefix, '-j8'], {
      cwd: plan.sdk, timeout: 1500000, stdio: ['ignore', fd, fd],
      env: { ...process.env, ...spec.env, PATH: path.resolve(plan.sdk, 'toolchain/bin') + path.delimiter + process.env.PATH },
    });
  } catch (error) {
    throw new Error('整机重建失败，原产物已保留在 ' + backup + '。检查 ' + compile_log + '：' + error.message);
  } finally { fs.closeSync(fd); }
  ctx.ensureActive();
  check(source === inputs(plan, output), '构建时输入发生变化，重新执行 --auto');
  const config = output + '/.config';
  if (!exists(config)) write(config, read(plan.sdk + '/.config'));
  check(sha(config) === sha(plan.sdk + '/.config'), '输出配置与本轮实际生效的配置不一致');
  const images = output + '/images/';
  const candidates = fs.readdirSync(images).filter(f => /^d21x_.*\.img$/i.test(f));
  check(candidates.length === 1, '新构建需明确唯一主镜像，检查 ' + images + ' 与打包日志 ' + compile_log);
  const record = { run_id: ctx.id, recorded_at: timestamp(), inputs: source, compile_log,
    log_sha256: sha(compile_log), elf: images + 'd21x.elf', map: images + 'd21x.map',
    image: images + candidates[0], config };
  for (const [key, hash] of Object.entries(artifactKeys)) {
    const file = record[key];
    check(exists(file) && fs.lstatSync(file).isFile() && fs.statSync(file).size > 0, '整机未生成 ' + file);
    record[hash] = sha(file);
  }
  record.image_size = fs.statSync(record.image).size;
  record.boot_version = shellStamp(output, record.elf);
  record.symbols = checkSymbols(plan, record.elf);
  record.nm = write(root + '/elf-nm.txt', nm(plan.sdk, record.elf, false));
  record.nm_sha256 = sha(record.nm);
  write(receipt, record);
  console.log('本轮整机已重建 ' + record.image + ' SHA256=' + record.sha256 + '。依据 ' + receipt +
    ' 重新运行 upgcmd 预检、冻结验证计划并填 build.json。仅烧录此镜像。');
  return record;
}

export function verifyLinked(ctx, plan, build) {
  const { output, receipt } = layout(ctx, plan);
  const record = json(receipt, null);
  check(matches(ctx, plan, output, record), '当前源码、计划或固件缺少本轮整机重建记录，返回 build 执行 --auto');
  for (const [key, hash] of Object.entries(artifactKeys)) {
    check(build[key] && local(build[key]) === record[key] && build[hash] === record[hash],
      key + ' 与本轮整机重建不符。按 ' + receipt + ' 重做预检、冻结计划和构建证据');
  }
  check(build.compile_log === record.compile_log, 'compile_log 必须指向本轮实际编译日志 ' + record.compile_log);
  checkSymbols(plan, record.elf);
  return record;
}
