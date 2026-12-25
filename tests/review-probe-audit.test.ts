import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const ASSETS = path.resolve('assets/driver-batch');
const asset = (name: string) => import(pathToFileURL(path.join(ASSETS, name)).href) as Promise<any>;
const probes: any = await asset('probes.mjs');
const planMod: any = await asset('plan.mjs');

const workspaces: string[] = [];
const ORIGINAL_CWD = process.cwd();
afterEach(() => {
  process.chdir(ORIGINAL_CWD);
  for (const root of workspaces.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

// Verbatim probe_original/probe_native excerpts from the WSL SDK snapshot at
// review ddceb7c (bsp/examples/test-<driver>/test_<driver>_native.c). They are
// embedded so this regression does not depend on a mutable external checkout.
// mtop additionally carries its file-scope volatile counter and rx-indicate
// helpers: those are a legitimate completion-event source and are accepted;
// its reg_base readback is what the audit rejects.
const SNAPSHOT_BROKEN: Record<string, string> = {
  audio: `
static int probe_original(struct dsh_sample *out)
{
    rt_device_t dev;
    struct rt_audio_caps caps;
    unsigned long done = 0;

    dev = rt_device_find("sound0");
    if (!dev)
        return -1;
    if (rt_device_open(dev, RT_DEVICE_OFLAG_WRONLY) != RT_EOK)
        return -1;
    done++;
    memset(&caps, 0, sizeof(caps));
    caps.main_type = AUDIO_TYPE_OUTPUT;
    caps.sub_type = AUDIO_DSP_PARAM;
    caps.udata.config.samplerate = 48000;
    caps.udata.config.channels = 2;
    caps.udata.config.samplebits = 16;
    if (rt_device_control(dev, AUDIO_CTL_CONFIGURE, &caps) != RT_EOK) {
        (void)rt_device_close(dev);
        return -1;
    }
    done++;
    memset(&caps, 0, sizeof(caps));
    caps.main_type = AUDIO_TYPE_OUTPUT;
    caps.sub_type = AUDIO_DSP_PARAM;
    if (rt_device_control(dev, AUDIO_CTL_GETCAPS, &caps) != RT_EOK) {
        (void)rt_device_close(dev);
        return -1;
    }
    done++;
    out->readback = caps.udata.config.samplerate;
    if (rt_device_close(dev) == RT_EOK)
        done++;
    out->events = done;
    return done == 4 ? 0 : -1;
}
static int probe_native(struct dsh_sample *out)
{
    struct aic_audio_native_caps caps;
    unsigned long completed = 0;
    int ret;

    ret = aic_audio_native_init();
    if (ret)
        return ret;
    if (aic_audio_native_open() != 0)
        return -1;
    completed++;
    memset(&caps, 0, sizeof(caps));
    caps.main_type = AIC_AUDIO_NATIVE_TYPE_OUTPUT;
    caps.sub_type = AIC_AUDIO_NATIVE_DSP_PARAM;
    caps.udata.config.samplerate = 48000;
    caps.udata.config.channels = 2;
    caps.udata.config.samplebits = 16;
    if (aic_audio_native_configure(&caps) != 0) {
        (void)aic_audio_native_close();
        return -1;
    }
    completed++;
    memset(&caps, 0, sizeof(caps));
    caps.main_type = AIC_AUDIO_NATIVE_TYPE_OUTPUT;
    caps.sub_type = AIC_AUDIO_NATIVE_DSP_PARAM;
    if (aic_audio_native_getcaps(&caps) != 0) {
        (void)aic_audio_native_close();
        return -1;
    }
    completed++;
    out->readback = caps.udata.config.samplerate;
    if (aic_audio_native_close() == 0)
        completed++;
    out->events = completed;
    return completed == 4 ? 0 : -1;
}
`,
  cap: `
static int probe_original(struct dsh_sample *out)
{
    rt_device_t dev;
    rt_uint32_t watermark = 1;
    unsigned long done = 0;

    dev = rt_device_find("cap0");
    if (!dev)
        return -1;
    if (rt_device_open(dev, RT_DEVICE_OFLAG_RDWR) != RT_EOK)
        return -1;
    done++;
    if (rt_device_control(dev, INPUTCAPTURE_CMD_SET_WATERMARK,
                          &watermark) != RT_EOK) {
        (void)rt_device_close(dev);
        return -1;
    }
    done++;
    out->readback = (unsigned long)hal_cap_reg2(0);
    if (rt_device_close(dev) == RT_EOK)
        done++;
    if (done != 3)
        return -1;
    out->events = done;
    return 0;
}
static int probe_native(struct dsh_sample *out)
{
    unsigned long completed = 0;

    if (!aic_cap_native_is_supported(0))
        return -1;
    if (aic_cap_native_open(0, NULL, NULL) != 0)
        return -1;
    completed++;
    if (aic_cap_native_set_watermark(0, 1) != 0) {
        (void)aic_cap_native_close(0);
        return -1;
    }
    completed++;
    out->readback = (unsigned long)hal_cap_reg2(0);
    if (aic_cap_native_close(0) == 0)
        completed++;
    if (completed != 3)
        return -1;
    out->events = completed;
    return 0;
}
`,
  display: `
static int probe_original(struct dsh_sample *out)
{
    struct aicfb_disp_prop prop;
    unsigned long done = 0;
    int i;
    int ret = -1;

    for (i = 0; i < 2; i++) {
        memset(&prop, 0, sizeof(prop));
        ret = aicfb_ioctl(AICFB_GET_DISP_PROP, &prop);
        if (ret == 0)
            done++;
    }
    if (ret != 0 || done != 2U)
        return -1;
    out->readback = ((unsigned long)(prop.bright & 0xffU) << 24) |
                    ((unsigned long)(prop.contrast & 0xffU) << 16) |
                    ((unsigned long)(prop.saturation & 0xffU) << 8) |
                    (unsigned long)(prop.hue & 0xffU);
    out->events = done;
    return 0;
}
static int probe_native(struct dsh_sample *out)
{
    struct aicfb_disp_prop prop;
    unsigned long completed = 0;
    int i;
    int ret = -1;

    if (aic_display_native_init() != 0)
        return -1;
    for (i = 0; i < 2; i++) {
        memset(&prop, 0, sizeof(prop));
        ret = aic_display_native_get_display_prop(&prop);
        if (ret == 0)
            completed++;
    }
    if (ret != 0 || completed != 2U)
        return -1;
    out->readback = ((unsigned long)(prop.bright & 0xffU) << 24) |
                    ((unsigned long)(prop.contrast & 0xffU) << 16) |
                    ((unsigned long)(prop.saturation & 0xffU) << 8) |
                    (unsigned long)(prop.hue & 0xffU);
    out->events = completed;
    return 0;
}
`,
  ge: `
static int probe_original(struct dsh_sample *out)
{
    struct aic_ge_client *client;
    uint32_t version = 0;
    int ret;
    unsigned long done = 0;

    client = aic_ge_open();
    if (!client)
        return -1;
    done++;
    ret = aic_ge_ioctl(client, IOC_GE_VERSION, &version);
    if (ret == 0)
        done++;
    if (aic_ge_close(client) == 0)
        done++;
    if (ret != 0 || done < 2)
        return -1;
    out->readback = (unsigned long)version;
    out->events = done;
    return 0;
}
static int probe_native(struct dsh_sample *out)
{
    struct aic_ge_client *client;
    uint32_t version = 0;
    int ret;
    unsigned long completed = 0;

    ret = aic_ge_native_init();
    if (ret)
        return ret;
    completed++;
    client = aic_ge_native_open();
    if (!client)
        return -1;
    completed++;
    ret = aic_ge_native_get_version(client, &version);
    if (ret == 0)
        completed++;
    if (aic_ge_native_close(client) == 0)
        completed++;
    if (ret != 0 || completed < 3)
        return -1;
    out->readback = (unsigned long)version;
    out->events = completed;
    return 0;
}
`,
  i2s: `
static int probe_original(struct dsh_sample *out)
{
    rt_device_t dev;
    struct rt_audio_caps caps;
    unsigned long done = 0;

    dev = rt_device_find("i2s0_sound");
    if (!dev)
        return -1;
    if (rt_device_open(dev, RT_DEVICE_OFLAG_RDWR) != RT_EOK)
        return -1;
    done++;
    memset(&caps, 0, sizeof(caps));
    caps.main_type = AUDIO_TYPE_OUTPUT;
    caps.sub_type = AUDIO_DSP_PARAM;
    caps.udata.config.samplerate = 48000;
    caps.udata.config.channels = 2;
    caps.udata.config.samplebits = 16;
    if (rt_device_control(dev, AUDIO_CTL_CONFIGURE, &caps) != RT_EOK) {
        (void)rt_device_close(dev);
        return -1;
    }
    done++;
    memset(&caps, 0, sizeof(caps));
    caps.main_type = AUDIO_TYPE_OUTPUT;
    caps.sub_type = AUDIO_DSP_PARAM;
    if (rt_device_control(dev, AUDIO_CTL_GETCAPS, &caps) != RT_EOK) {
        (void)rt_device_close(dev);
        return -1;
    }
    done++;
    out->readback = caps.udata.config.samplerate;
    if (rt_device_close(dev) == RT_EOK)
        done++;
    out->events = done;
    return done == 4 ? 0 : -1;
}
static int probe_native(struct dsh_sample *out)
{
    struct aic_audio_native_caps caps;
    unsigned long completed = 0;

    if (aic_i2s_native_init() != 0)
        return -1;
    completed++;
    memset(&caps, 0, sizeof(caps));
    caps.main_type = AIC_AUDIO_NATIVE_TYPE_OUTPUT;
    caps.sub_type = AIC_AUDIO_NATIVE_DSP_PARAM;
    caps.udata.config.samplerate = 48000;
    caps.udata.config.channels = 2;
    caps.udata.config.samplebits = 16;
    if (aic_i2s_native_configure(0, &caps) != 0)
        return -1;
    completed++;
    memset(&caps, 0, sizeof(caps));
    caps.main_type = AIC_AUDIO_NATIVE_TYPE_OUTPUT;
    caps.sub_type = AIC_AUDIO_NATIVE_DSP_PARAM;
    if (aic_i2s_native_getcaps(0, &caps) != 0)
        return -1;
    completed++;
    out->readback = caps.udata.config.samplerate;
    if (aic_i2s_native_stop(0, AIC_AUDIO_NATIVE_STREAM_REPLAY) == 0)
        completed++;
    out->events = completed;
    return completed == 4 ? 0 : -1;
}
`,
  mtop: `
static volatile unsigned long g_mtop_dsh_events;
static rt_err_t mtop_dsh_original_done(rt_device_t dev, rt_size_t size)
{
    (void)dev;
    (void)size;
    g_mtop_dsh_events++;
    return RT_EOK;
}
static void mtop_dsh_native_done(void *arg)
{
    (void)arg;
    g_mtop_dsh_events++;
}
static int probe_original(struct dsh_sample *out)
{
    rt_device_t dev;
    struct mtop_dev *mdev;
    unsigned int period = 1;
    unsigned int i;

    dev = rt_device_find("mtop");
    if (!dev)
        return -1;
    mdev = (struct mtop_dev *)dev;
    if (rt_device_open(dev, 0) != RT_EOK)
        return -1;
    g_mtop_dsh_events = 0;
    if (rt_device_set_rx_indicate(dev, mtop_dsh_original_done) != RT_EOK ||
        rt_device_control(dev, MTOP_SET_PERIOD_MODE, &period) != RT_EOK ||
        rt_device_control(dev, MTOP_ENABLE, NULL) != RT_EOK) {
        (void)rt_device_close(dev);
        return -1;
    }
    for (i = 0; i < 300U && g_mtop_dsh_events == 0; i++)
        LOS_TaskDelay(10);
    out->readback = (unsigned long)mdev->mtop_handle.reg_base;
    out->events = g_mtop_dsh_events;
    (void)rt_device_close(dev);
    return g_mtop_dsh_events ? 0 : -1;
}
static int probe_native(struct dsh_sample *out)
{
    struct aic_mtop_dev *handle;
    unsigned int i;

    if (aic_mtop_native_init() != 0)
        return -1;
    if (aic_mtop_native_open() != 0)
        return -1;
    g_mtop_dsh_events = 0;
    aic_mtop_native_set_rx_indicate(mtop_dsh_native_done, NULL);
    if (aic_mtop_native_set_period_mode(1) != 0 ||
        aic_mtop_native_enable() != 0) {
        (void)aic_mtop_native_close();
        return -1;
    }
    for (i = 0; i < 300U && g_mtop_dsh_events == 0; i++)
        LOS_TaskDelay(10);
    handle = aic_mtop_native_handle();
    if (!handle) {
        (void)aic_mtop_native_close();
        return -1;
    }
    out->readback = (unsigned long)handle->reg_base;
    out->events = g_mtop_dsh_events;
    (void)aic_mtop_native_close();
    return g_mtop_dsh_events ? 0 : -1;
}
`,
  pwm: `
static int probe_original(struct dsh_sample *out)
{
    rt_device_t dev;
    struct rt_pwm_configuration cfg;
    unsigned long done = 0;
    unsigned int i;
    int ret = -1;

    dev = rt_device_find("pwm");
    if (!dev)
        return -1;
    memset(&cfg, 0, sizeof(cfg));
    cfg.channel = 3;
    for (i = 0; i < 2U; i++) {
        ret = rt_device_control(dev, PWM_CMD_GET, &cfg);
        if (ret == RT_EOK)
            done++;
    }
    if (ret != RT_EOK || done != 2U)
        return -1;
    out->readback = (unsigned long)cfg.period;
    out->events = done;
    return 0;
}
static int probe_native(struct dsh_sample *out)
{
    struct aic_pwm_native_cfg cfg;
    unsigned long completed = 0;
    unsigned int i;
    int ret = -1;

    if (aic_pwm_native_init() != 0)
        return -1;
    memset(&cfg, 0, sizeof(cfg));
    cfg.channel = 3;
    for (i = 0; i < 2U; i++) {
        ret = aic_pwm_native_get(&cfg);
        if (ret == 0)
            completed++;
    }
    if (ret != 0 || completed != 2U)
        return -1;
    out->readback = (unsigned long)cfg.period;
    out->events = completed;
    return 0;
}
`,
  sdmc: `
static int probe_original(struct dsh_sample *out)
{
    static const char *const names[] = {"mmc1", "mmc1p0", "sd1", "sd0"};
    rt_device_t dev = NULL;
    struct rt_device_blk_geometry geo;
    unsigned long done = 0;
    unsigned int i;
    int ret;

    for (i = 0; i < (unsigned int)(sizeof(names) / sizeof(names[0])); i++) {
        dev = rt_device_find(names[i]);
        if (dev)
            break;
    }
    if (!dev)
        return -1;
    if (rt_device_open(dev, RT_DEVICE_FLAG_RDWR) != RT_EOK)
        return -1;
    done++;
    memset(&geo, 0, sizeof(geo));
    ret = rt_device_control(dev, RT_DEVICE_CTRL_BLK_GETGEOME, &geo);
    if (ret == RT_EOK)
        done++;
    if (rt_device_close(dev) == RT_EOK)
        done++;
    if (ret != RT_EOK || geo.bytes_per_sector == 0U)
        return -1;
    out->readback = (unsigned long)geo.bytes_per_sector;
    out->events = done;
    return 0;
}
static int probe_native(struct dsh_sample *out)
{
    struct aic_sdmc_native_host *host;
    struct aic_sdmc_native_info info;
    unsigned long completed = 0;

    if (aic_sdmc_native_init() != 0)
        return -1;
    completed++;
    host = aic_sdmc_native_host_get(1);
    if (!host)
        return -1;
    memset(&info, 0, sizeof(info));
    if (aic_sdmc_native_get_info(host, &info) != 0)
        return -1;
    completed++;
    if (info.max_blk_size == 0U)
        return -1;
    out->readback = (unsigned long)info.max_blk_size;
    out->events = completed;
    return 0;
}
`,
  uart: `
static int probe_original(struct dsh_sample *out)
{
    rt_device_t dev;
    struct serial_configure cfg;
    unsigned long done = 0;
    int i;
    int ret = -1;

    dev = rt_device_find("uart1");
    if (!dev)
        return -1;
    if (rt_device_open(dev, RT_DEVICE_FLAG_RDWR) != RT_EOK)
        return -1;
    for (i = 0; i < 2; i++) {
        memset(&cfg, 0, sizeof(cfg));
        ret = rt_device_control(dev, RT_SERIAL_GET_CONFIG, &cfg);
        if (ret == RT_EOK)
            done++;
    }
    (void)rt_device_close(dev);
    if (ret != RT_EOK || done != 2U || cfg.baud_rate == 0U)
        return -1;
    out->readback = (unsigned long)cfg.baud_rate;
    out->events = done;
    return 0;
}
static int probe_native(struct dsh_sample *out)
{
    struct aic_uart_native_config cfg;
    unsigned long completed = 0;
    int index;
    int i;
    int ret = -1;

    if (aic_uart_native_init() != 0)
        return -1;
    index = aic_uart_native_find("uart1");
    if (index < 0)
        return -1;
    for (i = 0; i < 2; i++) {
        memset(&cfg, 0, sizeof(cfg));
        ret = aic_uart_native_get_config((uint32_t)index, &cfg);
        if (ret == 0)
            completed++;
    }
    if (ret != 0 || completed != 2U || cfg.baud_rate == 0U)
        return -1;
    out->readback = (unsigned long)cfg.baud_rate;
    out->events = completed;
    return 0;
}
`,
  ve: `
static int probe_original(struct dsh_sample *out)
{
    struct aic_ve_client *client;
    unsigned long events = 0;
    int ret;

    client = drv_ve_open();
    if (!client)
        return -1;
    out->readback = readl(VE_BASE + 0x10);
    ret = drv_ve_control(client, IOC_VE_GET_CLIENT, NULL);
    if (ret == 0)
        events++;
    if (ret == 0) {
        ret = drv_ve_control(client, IOC_VE_PUT_CLIENT, NULL);
        if (ret == 0)
            events++;
    }
    (void)drv_ve_close(client);
    if (ret || !events)
        return -1;
    out->events = events;
    return 0;
}
static int probe_native(struct dsh_sample *out)
{
    struct aic_ve_client *client;
    unsigned long done = 0;
    int rc = 0;

    client = aic_ve_native_open();
    if (!client)
        return -1;
    out->readback = readl(VE_BASE + 0x10);
    rc = aic_ve_native_control(client, IOC_VE_GET_CLIENT, NULL);
    if (!rc) {
        done++;
        rc = aic_ve_native_control(client, IOC_VE_PUT_CLIENT, NULL);
        if (!rc)
            done++;
    }
    (void)aic_ve_native_close(client);
    if (rc || !done)
        return -1;
    out->events = done;
    return 0;
}
`,
  wdt: `
static int probe_original(struct dsh_sample *out)
{
    rt_device_t dev;
    uint16_t timeout = 0;
    unsigned long done = 0;
    int i;
    int ret = -1;

    dev = rt_device_find("wdt");
    if (!dev)
        return -1;
    if (rt_device_open(dev, RT_DEVICE_OFLAG_RDWR) != RT_EOK)
        return -1;
    for (i = 0; i < 2; i++) {
        ret = rt_device_control(dev, RT_DEVICE_CTRL_WDT_GET_TIMEOUT,
                                &timeout);
        if (ret == RT_EOK)
            done++;
    }
    (void)rt_device_close(dev);
    if (ret != RT_EOK || done != 2U)
        return -1;
    out->readback = (unsigned long)timeout;
    out->events = done;
    return 0;
}
static int probe_native(struct dsh_sample *out)
{
    uint16_t timeout = 0;
    unsigned long completed = 0;
    int i;
    int ret = -1;

    if (aic_wdt_native_init() != 0)
        return -1;
    for (i = 0; i < 2; i++) {
        ret = aic_wdt_native_get_timeout(&timeout);
        if (ret == 0)
            completed++;
    }
    if (ret != 0 || completed != 2U)
        return -1;
    out->readback = (unsigned long)timeout;
    out->events = completed;
    return 0;
}
`,
  wri: `
static int probe_original(struct dsh_sample *out)
{
    enum aic_reboot_reason reason;
    u32 flag;
    u32 version;
    unsigned long reads = 0;

    reason = aic_get_reboot_reason();
    reads++;
    flag = readl(WRI_RST_FLAG);
    reads++;
    version = readl(WRI_VERSION);
    reads++;
    out->readback = (unsigned long)version;
    out->events = reads;
    (void)flag;
    (void)reason;
    return 0;
}
static int probe_native(struct dsh_sample *out)
{
    enum aic_reboot_reason native_reason;
    u32 native_flag;
    u32 native_version;
    unsigned long completed = 0;

    native_reason = aic_wri_native_get_reboot_reason();
    completed++;
    native_flag = readl(WRI_RST_FLAG);
    completed++;
    native_version = readl(WRI_VERSION);
    completed++;
    out->readback = (unsigned long)native_version;
    out->events = completed;
    (void)native_flag;
    (void)native_reason;
    return 0;
}
`,
};

const SNAPSHOT_DRIVERS = ['audio', 'cap', 'display', 'ge', 'i2s', 'mtop', 'pwm', 'sdmc', 'uart', 've', 'wdt', 'wri'];

function auditMacroSource(source: string, driver: string) {
  const { macros } = probes.parseExportMacros(source);
  const built = [...macros.keys()].map((name: any) => ({ name, scenario: 'readback-event',
    a: 'ab_' + name + '_a', b: 'ab_' + name + '_b', protocol: 'dsh' }));
  const issues: string[] = probes.auditProbes({ driver, probes: built, source, sourceKind: 'macro', macros });
  return { built, issues };
}

function forProbe(issues: string[], name: string) {
  return issues.filter((i: string) => i.startsWith('probe_audit: ' + name + ' ')).join('\n');
}

it('rejects every current snapshot callback: 11 API-call accumulators plus mtop reg_base readback', () => {
  for (const driver of SNAPSHOT_DRIVERS) {
    const source = SNAPSHOT_BROKEN[driver] + '\nDSH_AB_EXPORT(' + driver + ', probe_original, probe_native);\n';
    const { built, issues } = auditMacroSource(source, driver);
    expect(built.map((p: any) => p.name), driver).toEqual([driver]);
    const text = issues.join('\n');
    expect(text, driver).toMatch(/probe_audit: /);
    if (driver === 'mtop') {
      // The volatile ISR counter is a real event source; only the static
      // register-base readback is rejected.
      expect(text, driver).toMatch(/readback 仅回填静态寄存器基址\/地址字段/);
      expect(text, driver).not.toMatch(/events 来自本地累加器|events 仅来自|events 不是真实完成事件/);
    } else {
      expect(text, driver).toMatch(/events 来自本地累加器\/回调内自增计数/);
      expect(text, driver).toMatch(/不是真实完成事件/);
      // All count-based snapshot readbacks are measured values (out-params,
      // API-filled structs, readl/hal read) and must NOT be flagged.
      expect(text, driver).not.toMatch(/readback /);
    }
  }
});

it('accepts real event-based callbacks: volatile ISR counter, *_count getter, readl, snapshot fields and timeleft delta', () => {
  const source = [
    'static volatile unsigned long g_good_events = 0;',
    'static void good_isr(void *arg) { (void)arg; g_good_events++; }',
    // 1) file-scope volatile counter incremented by an ISR helper + output-param readback
    'int gv_orig(struct dsh_sample *out) {',
    '    struct aic_ge_client *client = aic_ge_open();',
    '    uint32_t version = 0;',
    '    if (!client) return -1;',
    '    g_good_events = 0;',
    '    if (aic_ge_irq_enable(client, good_isr, NULL) != 0) { aic_ge_close(client); return -1; }',
    '    if (aic_ge_ioctl(client, IOC_GE_VERSION, &version) != 0) { aic_ge_close(client); return -1; }',
    '    for (int i = 0; i < 100 && g_good_events == 0; i++) LOS_TaskDelay(10);',
    '    out->readback = (unsigned long)version;',
    '    out->events = g_good_events;',
    '    aic_ge_close(client);',
    '    return g_good_events ? 0 : -1;',
    '}',
    'int gv_native(struct dsh_sample *out) {',
    '    struct aic_ge_native_client *client = aic_ge_native_open();',
    '    uint32_t version = 0;',
    '    if (!client) return -1;',
    '    if (aic_ge_native_get_version(client, &version) != 0) { aic_ge_native_close(client); return -1; }',
    '    out->readback = version;',
    '    out->events = readl(GE_IRQ_STATUS) & 0x3u;',
    '    aic_ge_native_close(client);',
    '    return out->events ? 0 : -1;',
    '}',
    // 2) event/counter getter (with and without an output parameter)
    'int gg_orig(struct dsh_sample *out) {',
    '    struct aic_display_orig_info info;',
    '    if (aic_display_orig_get_info(&info) != 0) return -1;',
    '    out->readback = (unsigned long)info.width;',
    '    out->events = (unsigned long)aic_display_orig_get_vsync_count();',
    '    return 0;',
    '}',
    'int gg_native(struct dsh_sample *out) {',
    '    struct aic_display_native_info info;',
    '    uint32_t count = 0;',
    '    if (aic_display_native_get_info(&info) != 0) return -1;',
    '    if (aic_display_native_get_vsync_count(&count) != 0) return -1;',
    '    out->readback = (unsigned long)info.width;',
    '    out->events = count;',
    '    return 0;',
    '}',
    // 3) hardware register read (readl / hal_*) and register-read readback
    'int gr_orig(struct dsh_sample *out) {',
    '    u32 flag = hal_wri_read_flag();',
    '    out->readback = readl(WRI_VERSION);',
    '    out->events = flag & 0x7u;',
    '    return 0;',
    '}',
    'int gr_native(struct dsh_sample *out) {',
    '    u32 flag;',
    '    u32 version = 0;',
    '    flag = readl(WRI_RST_FLAG);',
    '    if (aic_wri_native_get_version(&version) != 0) return -1;',
    '    out->readback = version;',
    '    out->events = (flag >> 1) & 0x3u;',
    '    return 0;',
    '}',
    // 4) API-filled snapshot field + output-parameter count
    'int go_orig(struct dsh_sample *out) {',
    '    struct aic_uart_orig_stats stats;',
    '    memset(&stats, 0, sizeof(stats));',
    '    if (aic_uart_orig_get_stats(&stats) != 0) return -1;',
    '    out->readback = stats.baud;',
    '    out->events = stats.rx_count;',
    '    return 0;',
    '}',
    'int go_native(struct dsh_sample *out) {',
    '    struct aic_uart_native_stats stats;',
    '    uint32_t baud = 0;',
    '    uint32_t count = 0;',
    '    if (aic_uart_native_get_stats(&stats) != 0) return -1;',
    '    if (aic_uart_native_get_baud(&baud) != 0) return -1;',
    '    if (aic_uart_native_get_rx_count(&count) != 0) return -1;',
    '    out->readback = baud;',
    '    out->events = count;',
    '    return 0;',
    '}',
    // 5) measured timeleft delta (real counter decrement, not API calls)
    'int gd_orig(struct dsh_sample *out) {',
    '    uint32_t start, end;',
    '    start = aic_wdt_orig_get_timeleft();',
    '    for (int i = 0; i < 20; i++) LOS_TaskDelay(1);',
    '    end = aic_wdt_orig_get_timeleft();',
    '    out->readback = aic_wdt_orig_get_timeout();',
    '    out->events = (unsigned long)(start - end);',
    '    return start > end ? 0 : -1;',
    '}',
    'int gd_native(struct dsh_sample *out) {',
    '    uint32_t start = 0;',
    '    uint32_t end = 0;',
    '    uint32_t timeout = 0;',
    '    start = aic_wdt_native_get_timeleft();',
    '    for (int i = 0; i < 20; i++) LOS_TaskDelay(1);',
    '    end = aic_wdt_native_get_timeleft();',
    '    if (aic_wdt_native_get_timeout(&timeout) != 0) return -1;',
    '    out->readback = timeout;',
    '    out->events = (unsigned long)(start - end);',
    '    return start > end ? 0 : -1;',
    '}',
    'DSH_AB_EXPORT(good_volatile, gv_orig, gv_native);',
    'DSH_AB_EXPORT(good_getter, gg_orig, gg_native);',
    'DSH_AB_EXPORT(good_reg, gr_orig, gr_native);',
    'DSH_AB_EXPORT(good_output, go_orig, go_native);',
    'DSH_AB_EXPORT(good_delta, gd_orig, gd_native);',
  ].join('\n');
  const { built, issues } = auditMacroSource(source, 'dma');
  expect(built).toHaveLength(5);
  expect(issues).toEqual([]);
});

it('rejects laundered counters, API return codes, config fields and weak readbacks', () => {
  const source = [
    'static volatile unsigned long g_bad_events = 0;',
    'static volatile unsigned long g_bad_volatile = 0;',
    // volatile global incremented INSIDE the probe callback is still a call counter
    'int launder_orig(struct dsh_sample *out) {',
    '    uint32_t value = 0;',
    '    if (aic_ge_orig_get_version(&value) != 0) return -1;',
    '    g_bad_events = 0;',
    '    g_bad_events++;',
    '    out->readback = value;',
    '    out->events = g_bad_events;',
    '    return 0;',
    '}',
    'int launder_native(struct dsh_sample *out) {',
    '    uint32_t value = 0;',
    '    if (aic_ge_native_get_version(&value) != 0) return -1;',
    '    g_bad_events = 0;',
    '    g_bad_events++;',
    '    out->readback = value;',
    '    out->events = g_bad_events;',
    '    return 0;',
    '}',
    // API return status cast to unsigned long as events
    'int retcast_orig(struct dsh_sample *out) {',
    '    uint32_t cfg_value = 0;',
    '    int ret;',
    '    ret = aic_uart_orig_get_config(0, &cfg_value);',
    '    if (ret != 0) return -1;',
    '    out->readback = cfg_value;',
    '    out->events = (unsigned long)ret;',
    '    return 0;',
    '}',
    'int retcast_native(struct dsh_sample *out) {',
    '    uint32_t cfg_value = 0;',
    '    int rc;',
    '    rc = aic_uart_native_get_config(0, &cfg_value);',
    '    if (rc != 0) return -1;',
    '    out->readback = cfg_value;',
    '    out->events = (unsigned long)rc;',
    '    return 0;',
    '}',
    // direct status-returning API call used as events
    'int direct_orig(struct dsh_sample *out) {',
    '    uint32_t cfg_value = 0;',
    '    out->readback = 0;',
    '    if (aic_uart_orig_get_config(0, &cfg_value) != 0) return -1;',
    '    out->readback = cfg_value;',
    '    out->events = (unsigned long)aic_uart_orig_get_config(0, &cfg_value);',
    '    return 0;',
    '}',
    'int direct_native(struct dsh_sample *out) {',
    '    uint32_t cfg_value = 0;',
    '    if (aic_uart_native_get_config(0, &cfg_value) != 0) return -1;',
    '    out->readback = cfg_value;',
    '    out->events = (unsigned long)aic_uart_native_get_config(0, &cfg_value);',
    '    return 0;',
    '}',
    // non-event configuration snapshot field used as events
    'int cfgfield_orig(struct dsh_sample *out) {',
    '    struct serial_configure cfg;',
    '    rt_device_t dev = rt_device_find("uart1");',
    '    if (!dev) return -1;',
    '    if (rt_device_open(dev, RT_DEVICE_FLAG_RDWR) != RT_EOK) return -1;',
    '    if (rt_device_control(dev, RT_SERIAL_GET_CONFIG, &cfg) != RT_EOK) return -1;',
    '    out->readback = (unsigned long)cfg.baud_rate;',
    '    out->events = (unsigned long)cfg.baud_rate;',
    '    (void)rt_device_close(dev);',
    '    return 0;',
    '}',
    'int cfgfield_native(struct dsh_sample *out) {',
    '    struct aic_uart_native_config cfg;',
    '    if (aic_uart_native_get_config(0, &cfg) != 0) return -1;',
    '    out->readback = (unsigned long)cfg.baud_rate;',
    '    out->events = (unsigned long)(cfg.baud_rate & 0xffu);',
    '    return 0;',
    '}',
    // constant-cast readback
    'int constread_orig(struct dsh_sample *out) {',
    '    out->readback = (unsigned long)0x10;',
    '    out->events = readl(GE_STATUS_REG) & 0x1u;',
    '    return 0;',
    '}',
    'int constread_native(struct dsh_sample *out) {',
    '    out->readback = 0x20u;',
    '    out->events = readl(GE_NATIVE_STATUS_REG) & 0x1u;',
    '    return 0;',
    '}',
    // uninitialized local readback
    'int uninit_orig(struct dsh_sample *out) {',
    '    unsigned long value;',
    '    out->readback = value;',
    '    out->events = readl(GE_A_STATUS) & 1u;',
    '    return 0;',
    '}',
    'int uninit_native(struct dsh_sample *out) {',
    '    unsigned long other;',
    '    out->readback = other;',
    '    out->events = readl(GE_B_STATUS) & 1u;',
    '    return 0;',
    '}',
    // API return code used as readback
    'int statusread_orig(struct dsh_sample *out) {',
    '    uint32_t cfg_value = 0;',
    '    int ret = aic_ge_orig_get_config(&cfg_value);',
    '    out->readback = (unsigned long)ret;',
    '    out->events = readl(GE_C_STATUS) & 1u;',
    '    return 0;',
    '}',
    'int statusread_native(struct dsh_sample *out) {',
    '    uint32_t cfg_value = 0;',
    '    int rc = aic_ge_native_get_config(&cfg_value);',
    '    out->readback = (unsigned long)rc;',
    '    out->events = readl(GE_D_STATUS) & 1u;',
    '    return 0;',
    '}',
    // static register-base metadata used as readback (mtop-like)
    'int baseaddr_orig(struct dsh_sample *out) {',
    '    struct aic_mtop_orig_dev *handle = aic_mtop_orig_handle();',
    '    if (!handle) return -1;',
    '    out->readback = (unsigned long)handle->reg_base;',
    '    out->events = handle->irq_count;',
    '    return 0;',
    '}',
    'int baseaddr_native(struct dsh_sample *out) {',
    '    struct aic_mtop_native_dev *handle = aic_mtop_native_handle();',
    '    if (!handle) return -1;',
    '    out->readback = (unsigned long)handle->reg_base;',
    '    out->events = handle->irq_count;',
    '    return 0;',
    '}',
    // real counter mixed with a local accumulator is still rejected
    'int accmix_orig(struct dsh_sample *out) {',
    '    uint32_t value = 0;',
    '    unsigned long done = 0;',
    '    if (aic_ge_orig_get_version(&value) != 0) return -1;',
    '    done++;',
    '    out->readback = value;',
    '    out->events = g_bad_volatile + done;',
    '    return 0;',
    '}',
    'int accmix_native(struct dsh_sample *out) {',
    '    uint32_t value = 0;',
    '    unsigned long completed = 0;',
    '    if (aic_ge_native_get_version(&value) != 0) return -1;',
    '    completed += 1;',
    '    out->readback = value;',
    '    out->events = g_bad_volatile + completed;',
    '    return 0;',
    '}',
    // constant events
    'int constevents_orig(struct dsh_sample *out) {',
    '    uint32_t value = 0;',
    '    if (aic_ge_orig_get_version(&value) != 0) return -1;',
    '    out->readback = value;',
    '    out->events = 2;',
    '    return 0;',
    '}',
    'int constevents_native(struct dsh_sample *out) {',
    '    uint32_t value = 0;',
    '    if (aic_ge_native_get_version(&value) != 0) return -1;',
    '    out->readback = value;',
    '    out->events = 3;',
    '    return 0;',
    '}',
    'DSH_AB_EXPORT(launder, launder_orig, launder_native);',
    'DSH_AB_EXPORT(retcast, retcast_orig, retcast_native);',
    'DSH_AB_EXPORT(direct, direct_orig, direct_native);',
    'DSH_AB_EXPORT(cfgfield, cfgfield_orig, cfgfield_native);',
    'DSH_AB_EXPORT(constread, constread_orig, constread_native);',
    'DSH_AB_EXPORT(uninitread, uninit_orig, uninit_native);',
    'DSH_AB_EXPORT(statusread, statusread_orig, statusread_native);',
    'DSH_AB_EXPORT(baseaddr, baseaddr_orig, baseaddr_native);',
    'DSH_AB_EXPORT(accmix, accmix_orig, accmix_native);',
    'DSH_AB_EXPORT(constevents, constevents_orig, constevents_native);',
  ].join('\n');
  const { issues } = auditMacroSource(source, 'dma');
  expect(forProbe(issues, 'launder')).toMatch(/events 来自本地累加器\/回调内自增计数/);
  expect(forProbe(issues, 'retcast')).toMatch(/events 仅来自 API 返回值\/状态码/);
  expect(forProbe(issues, 'direct')).toMatch(/events 仅来自 API 返回值\/状态码/);
  expect(forProbe(issues, 'cfgfield')).toMatch(/events 仅来自 API 返回值\/状态码或非事件配置快照/);
  expect(forProbe(issues, 'constread')).toMatch(/readback 仅回填常量/);
  expect(forProbe(issues, 'constread')).not.toMatch(/events /);
  expect(forProbe(issues, 'uninitread')).toMatch(/readback 引用未初始化\/未写入的本地变量/);
  expect(forProbe(issues, 'statusread')).toMatch(/readback 仅来自 API 返回值\/状态码或句柄/);
  expect(forProbe(issues, 'baseaddr')).toMatch(/readback 仅回填静态寄存器基址\/地址字段/);
  expect(forProbe(issues, 'baseaddr')).not.toMatch(/events /);
  expect(forProbe(issues, 'accmix')).toMatch(/events 来自本地累加器\/回调内自增计数/);
  expect(forProbe(issues, 'constevents')).toMatch(/events 仅回填常量/);
});

it('sampleProbe enforces positive events, L2 snapshot equality and L3 event-count equality for DSH replies', () => {
  const probe = { name: 'ge', scenario: 'readback-event', a: 'ab_ge_a', b: 'ab_ge_b', protocol: 'dsh' };
  const reply = (opts: { result?: string; snap?: number | string; events?: number | string | null } = {}) => {
    const lines = ['ab_ge_x', 'DSH_SNAP ge ' + (opts.snap ?? 42)];
    lines.unshift('DSH_RESULT ge ' + (opts.result ?? 'ok'));
    if (opts.events !== null && opts.events !== undefined) lines.push('DSH_EVENT ge ' + opts.events);
    return lines;
  };
  const judge = (a: string[], b: string[]) => {
    const ma = probes.sampleProbe(probe, a, 'a');
    const mb = probes.sampleProbe(probe, b, 'b');
    // Mirrors verify.mjs judge(): L2 compares readback snapshots, L3 compares
    // positive event counts (both are recomputed from the raw logs).
    return { ma, mb, l2: ma.snapshot === mb.snapshot ? 'PASS' : 'FAIL', l3: ma.events === mb.events ? 'PASS' : 'FAIL' };
  };

  // 1) no event: DSH_EVENT 0 or missing is rejected before any L3 PASS.
  expect(() => probes.sampleProbe(probe, reply({ events: 0 }), 'a')).toThrow(/未记录实际事件/);
  expect(() => probes.sampleProbe(probe, reply({ events: null }), 'a')).toThrow(/缺少唯一的 DSH_EVENT/);
  expect(() => probes.sampleProbe(probe, reply({ events: 'x' }), 'a')).toThrow(/缺少唯一的 DSH_EVENT/);

  // 2) differing event counts: both sides parse positive events, L2 passes but L3 fails.
  const differs = judge(reply({ events: 1 }), reply({ events: 2 }));
  expect(differs.ma.events).toBe('1');
  expect(differs.mb.events).toBe('2');
  expect(differs.l2).toBe('PASS');
  expect(differs.l3).toBe('FAIL');

  // 3) readback error: explicit DSH_FAIL is rejected, and a readback mismatch is L2 FAIL
  // even when the event counts agree.
  expect(() => probes.sampleProbe(probe, [...reply({ events: 1 }), 'DSH_FAIL ge rc=1'], 'a')).toThrow(/命令失败或板上异常/);
  const mismatch = judge(reply({ snap: 42, events: 1 }), reply({ snap: 43, events: 1 }));
  expect(mismatch.l2).toBe('FAIL');
  expect(mismatch.l3).toBe('PASS');

  // 4) real success: same measured readback and same positive completion count -> L2/L3 PASS.
  const ok = judge(reply({ snap: 42, events: 1 }), reply({ snap: 42, events: 1 }));
  expect(ok.ma).toEqual({ snapshot: 'readback=42\n', events: '1', protocol: 'dsh' });
  expect(ok.mb).toEqual({ snapshot: 'readback=42\n', events: '1', protocol: 'dsh' });
  expect(ok.l2).toBe('PASS');
  expect(ok.l3).toBe('PASS');
});

function planWorkspace(drivers: string[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-probe-audit-'));
  workspaces.push(root);
  const file = (p: string) => path.join(root, p);
  const write = (p: string, data: unknown) => {
    fs.mkdirSync(path.dirname(file(p)), { recursive: true });
    fs.writeFileSync(file(p), typeof data === 'string' ? data : JSON.stringify(data));
  };
  write('.hm2b/latest.json', { runs: { s1: { active_run_id: 'R1' } } });
  write('.hm2b/runs/R1/state.json', { run_id: 'R1', session_id: 's1', platform: 'd21x', status: 'running', current_step_id: 'driver-port', steps: [] });
  write('.hm2b/runs/R1/platform.json', { evidence: { nativeSurvey: { masterData:
    Object.fromEntries(drivers.map(d => [d, { class: 'C1', verify: 'T1' }])) } } });
  write('.drvport/native-inventory.json', { drivers: drivers.map(d => ({ driver: d, class: 'C1', verify: 'T1' })),
    drv_dir: 'sdk/bsp/artinchip/drv' });
  write('.drvport/native-rewrite-plans.json', drivers.map(d => ({ driver: d, action_plan: '迁移 ' + d,
    outputs: ['bsp/artinchip/drv/' + d + '/drv_' + d + '_native.c', 'bsp/examples/test-' + d + '/test_' + d + '_native.c'] })));
  for (const d of drivers) write('sdk/bsp/artinchip/drv/' + d + '/drv_' + d + '.c', 'rt_device_t dev;');
  return { root, file, write };
}

it('generates T1 measure/work-order text that requires real observed events and the four validation cases', () => {
  const drivers = ['dma', 'audio', 'cap', 'display', 'ge', 'i2c', 'i2s', 'mtop', 'psadc', 'pwm', 'rtc', 'sdmc', 'tsen', 'uart', 've', 'wdt', 'wri'];
  const ws = planWorkspace(drivers);
  const ctx = { id: 'R1', dir: 'logs/hm2b/R1/driver-batch', state: { target_drivers: drivers }, ensureActive() {} };
  process.chdir(ws.root);
  const plan = planMod.makePlan(ctx);
  planMod.handoff(ctx, plan);

  const contractParts = [
    '两侧使用相同输入与同语义硬件状态',
    'out->events 必须是实际观测到的真实完成事件（硬件完成/中断/状态事件）计数',
    '禁止用 API 调用成功次数、返回值或本地累加器代替',
    '无事件（DSH_EVENT 为 0 或缺失）→失败',
    '两侧事件数不同→L3 FAIL',
    '回读错误（DSH_FAIL 或 L2 快照不一致）→L2 FAIL',
    '真实成功且两侧 readback 与 events 均一致→PASS',
  ];
  expect(plan.rows).toHaveLength(17);
  for (const row of plan.rows) {
    expect(row.probe.measure, row.driver).toContain('真实完成事件');
    for (const part of contractParts) expect(row.probe.measure, row.driver + ' / ' + part).toContain(part);
    // Driver-specific event description survives next to the shared contract.
    expect(row.probe.measure, row.driver).not.toMatch(/统计完成|统计一次完成事件/);
  }
  const byName = (n: string) => plan.rows.find((r: any) => r.driver === n);
  expect(byName('ge').probe.measure).toContain('GE 作业完成中断事件');
  expect(byName('uart').probe.measure).toContain('内部环回一个字节');
  expect(byName('wdt').probe.measure).toContain('看门狗计数器的真实递减事件');
  expect(byName('mtop').probe.measure).toContain('真实监控使能/状态位');
  expect(byName('wri').probe.measure).toContain('核对最近一次真实启动事件');

  const gePlan = fs.readFileSync(ws.file('logs/ab-plan/ge.md'), 'utf8');
  expect(gePlan).toContain('禁止把 API 调用成功次数、返回值或本地累加器（done++/completed++/固定 2 次读）写入 out->events');
  expect(gePlan).toContain('file-scope static volatile/_Atomic 且由 ISR/回调助手递增的计数器');
  expect(gePlan).toContain('readl/readw/readb/readq 或 hal_* 寄存器读');
  expect(gePlan).toContain('必须验证四种情况：无事件（DSH_EVENT 为 0 或缺失）→失败；两侧事件数不同→L3 FAIL；回读错误（DSH_FAIL 或 L2 快照不一致）→L2 FAIL；真实成功且两侧 readback 与 events 均一致→PASS');
  expect(gePlan).toContain('L3 要求两侧事件计数相等且 >0');
  expect(fs.readFileSync(ws.file('logs/ab-plan/uart.md'), 'utf8')).toContain(contractParts[1]);
  expect(ws.file('logs/hm2b/R1/driver-batch/plans/ge.md')).toBeTruthy();
  expect(fs.readFileSync(ws.file('logs/hm2b/R1/driver-batch/plans/ge.md'), 'utf8')).toContain('必须验证四种情况');
});
