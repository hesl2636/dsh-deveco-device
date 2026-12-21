// xts_config 代码片段合集（L0）
// 占位符：
//   {{vendor}}        = 厂商名（PROJECT.md vendor）
//   {{product_name}}  = 产品名（config.json elf_name）
//   {{board_name}}    = 板卡名
//   {{chip}}          = 芯片型号
//   {{nfile}}         = 文件描述符数（64K RAM 建议 16）
// 用法：逐段替换占位符 → edit 到对应文件 → 校验（vars 必传，键名固定）：
//   oh_verify(target="out/<product>", level=L2, task=xts_config,
//             vars='{"vendor":"<vendor>","board":"<board>","product":"<product>","chip":"<chip>"}')
//   注：契约 vars 用 product/board（不是本文件的 product_name/board_name）；值按 PROJECT.md 实际字段填
// 原理/约束见 xts-l0.md §步骤 1 xts_config + §核心约束
// 段号与 xts-l0.md 子步骤 1:1 对齐

// ===== 段 1: config.json — force_link_libs + XTS 子系统 =====
// 目标: vendor/{{vendor}}/{{product_name}}/config.json
// 🚨 module_Acts* 条目随 OH 版本最小集变化——执行 `repo info | grep 'Manifest branch'` 获取版本，
//    对照 xts.md §参考基线表确定模块，`grep -rn "hctest_suite" test/xts/acts/` 确认源码存在。
//    以下为示例，按实际版本增删 module_Acts* 条目。
{
  "subsystems": [
    {
      "subsystem": "xts",
      "components": [
        { "component": "acts", "features": [
            "enable_ohos_test_xts_acts_use_thirdparty_lwip = false"
        ]},
        { "component": "tools", "features": [] },
        { "component": "device_attest_lite", "features": [] }
      ]
    }
  ],
  "bin_list": [{
    "elf_name": "{{product_name}}",
    "enable": "true",
    "force_link_libs": [
      "bootstrap",
      "hctest",
      "broadcast",
      "module_ActsBootstrapTest",
      "module_ActsDfxFuncTest",
      "module_ActsHieventLiteTest",
      "module_ActsSamgrTest"
    ]
  }]
}

// ===== 段 2: config.json — 组件 features（内存优化）=====
// 目标: 同上 config.json 的 subsystems 中追加
{
  "component": "hilog_lite", "features": [
    "hilog_lite_log_static_cache_size = 512",
    "hilog_lite_hiview_hilog_file_buf_size = 256"
  ]
},
{ "component": "hiview_lite", "features": ["hiview_lite_stack_size = 2048"]},
{ "component": "samgr_lite", "features": ["config_ohos_systemabilitymgr_samgr_lite_shared_task_size = 1024"]}

// ===== 段 3: target_config.h — 内核参数（64K RAM）=====
// 目标: device/board/{{vendor}}/{{board_name}}/liteos_m/include/target_config.h
#define LOSCFG_BASE_CORE_TSK_LIMIT          32    // 最大任务数
#define LOSCFG_BASE_IPC_SEM_LIMIT           32    // 信号量上限
#define LOSCFG_BASE_IPC_MUX_LIMIT           32    // 互斥锁上限（≥16）
#define LOSCFG_BASE_IPC_QUEUE_LIMIT         20    // 队列上限（≥20）
#define LOSCFG_BASE_CORE_SWTMR_LIMIT        8     // 软件定时器上限

// ===== 段 4: 链接脚本 — .zinitcall 段 KEEP =====
// 目标: device/board/{{vendor}}/{{board_name}}/liteos_m/linker/{{chip}}.ld
// merge 模式: device/soc/{{vendor}}/{{chip}}/sdk/lib/gcc/{{chip}}_flash.ld
.zinitcall : {
    __zinitcall_bsp_start = .;       KEEP (*(.zinitcall.bsp0.init)) ... __zinitcall_bsp_end = .;
    __zinitcall_device_start = .;    KEEP (*(.zinitcall.device0.init)) ... __zinitcall_device_end = .;
    __zinitcall_core_start = .;      KEEP (*(.zinitcall.core0.init)) ... __zinitcall_core_end = .;
    __zinitcall_sys_service_start = .; KEEP (*(.zinitcall.sys.service0.init)) ... __zinitcall_sys_service_end = .;
    __zinitcall_sys_feature_start = .; KEEP (*(.zinitcall.sys.feature0.init)) ... __zinitcall_sys_feature_end = .;
    __zinitcall_run_start = .;       KEEP (*(.zinitcall.run0.init)) ... __zinitcall_run_end = .;
    __zinitcall_test_start = .;      KEEP (*(.zinitcall.test0.init))
                                     KEEP (*(.zinitcall.test1.init))
                                     KEEP (*(.zinitcall.test2.init))
                                     KEEP (*(.zinitcall.test3.init))
                                     KEEP (*(.zinitcall.test4.init))
                                     __zinitcall_test_end = .;
    __zinitcall_app_service_start = .; KEEP (*(.zinitcall.app.service0.init)) ... __zinitcall_app_service_end = .;
    __zinitcall_app_feature_start = .; KEEP (*(.zinitcall.app.feature0.init)) ... __zinitcall_app_feature_end = .;
    __zinitcall_exit_start = .;      KEEP (*(.zinitcall.exit0.init)) ... __zinitcall_exit_end = .;
} > FLASH

// ===== 段 5: BUILD.gn — --whole-archive 应用 force_link_libs =====
// 目标: device/board/{{vendor}}/{{board_name}}/liteos_m/BUILD.gn
config("public") {
    ldflags = ["-L./libs", "-Wl,--whole-archive"]
    foreach(force_link_lib, force_link_libs) {
        ldflags += ["-l${force_link_lib}"]
    }
    ldflags += ["-Wl,--no-whole-archive"]
}

// ===== 段 6: config.gni — 文件描述符裁剪 =====
// 目标: device/board/{{vendor}}/{{board_name}}/liteos_m/config.gni board_cflags
// 只传 NFILE——NQUEUE 无消费者且无守卫，传了会宏重定义（xts-l0.md 陷阱 D）
"-DCONFIG_NFILE_DESCRIPTORS={{nfile}}",
