# HDF 驱动编程规范

源文档：[OpenHarmony-hdf-coding-guide.md](https://gitcode.com/openharmony/docs/blob/master/zh-cn/contribute/OpenHarmony-hdf-coding-guide.md)

## 目录
1. [总则](#总则)
2. [HDF 核心框架](#hdf-核心框架)
3. [HCS 配置规范](#hcs-配置规范)
4. [HCS 宏](#hcs-宏)
5. [HDF 工具](#hdf-工具)
6. [OSAL 框架](#osal-框架)
7. [PAL 框架](#pal-框架)

## 总则

- 驱动程序应使用 HDF 框架能力实现（驱动加载/服务管理/消息机制 + OSAL + PAL）。
- 遵循规范开发能同时满足内核态和用户态的驱动，用 OSAL/PAL 屏蔽形态差异。
- 编译脚本包含 `drivers/framework/include` 目录（不包含子模块目录）。

```gn
config("xxxx_private_config") {
  include_dirs = ["//drivers/framework/include"]
}
```

```c
#include <core/hdf_device_desc.h>  // 正确
#include <hdf_device_desc.h>        // 不建议
```

## HDF 核心框架

### HdfDriverEntry

驱动入口对象，三个方法各有职责：

```c
struct HdfDriverEntry g_sampleDriverEntry = {
    .moduleVersion = 1,
    .moduleName = "sample_driver",
    .Bind = SampleDriverBind,      // 绑定对外服务接口到 HDF
    .Init = SampleDriverInit,      // 初始化驱动业务
    .Release = SampleDriverRelease, // 释放资源（异常时也调用）
};
HDF_INIT(g_sampleDriverEntry);
```

### 驱动服务结构

首个成员必须是 `IDeviceIoService`：

```c
struct ISampleDriverService {
    struct IDeviceIoService ioService;  // 必须是首个成员
    int32_t (*FunctionA)(void);
    int32_t (*FunctionB)(uint32_t inputCode);
};
```

### Bind 方法

必须完成全部驱动服务接口绑定，禁止定义为 NULL：

```c
int32_t SampleDriverBind(struct HdfDeviceObject *deviceObject) {
    static struct ISampleDriverService sampleDriver = {
        .FunctionA = SampleDriverServiceA,
        .FunctionB = NULL,  // 禁止！
    };
    deviceObject->service = &sampleDriver.ioService;
    return HDF_SUCCESS;
}
```

### Init 方法

建议调用 `HdfDeviceSetClass` 设置驱动类型：

```c
int32_t SampleDriverInit(struct HdfDeviceObject *deviceObject) {
    if (!HdfDeviceSetClass(deviceObject, DEVICE_CLASS_DISPLAY)) {
        HDF_LOGE("HdfDeviceSetClass failed");
        return HDF_FAILURE;
    }
    return HDF_SUCCESS;
}
```

## HCS 配置规范

HCS（HDF Configuration Source）实现配置与驱动代码解耦。

### 目录规划

```
vendor/<厂商>/<开发板>/hdf_config                  # 内核态配置
vendor/<厂商>/<开发板>_standard/hdf_config/khdf     # 标准系统内核态
vendor/<厂商>/<开发板>_standard/hdf_config/uhdf     # 标准系统用户态
```

### 设备描述配置（device_info.hcs）

继承已有模板，减少重复配置：

```
root {
    device_info {
        match_attr = "hdf_manager";
        template host {
            hostName = "";
            priority = 100;
            template device {
                template deviceNode {
                    policy = 0;
                    priority = 100;
                    preload = 0;
                    permission = 0664;
                    moduleName = "";
                    serviceName = "";
                    deviceMatchAttr = "";
                }
            }
        }
        sample_host :: host {
            hostName = "host0";
            device_sample :: device {
                device0 :: deviceNode {
                    policy = 1;
                    moduleName = "sample_driver";
                    serviceName = "sample_service";
                    deviceMatchAttr = "sample_config";
                }
            }
        }
    }
}
```

### 禁止重复配置

同一类设备放同一 Host，禁止重复配置 Host。一个 Device 只属一类，禁止跨 Host 重复配置。

### policy 字段（服务发布策略）

| 值 | 含义 |
|----|------|
| 0 | 不提供服务 |
| 1 | 对内核态发布 |
| 2 | 对内核态和用户态发布 |
| 3 | 不发布但可被订阅 |
| 4 | 私有，不发布不可订阅 |

按业务规则设置，禁止不必要的发布策略。

### permission 字段

Unix 文件权限八进制（如 0640），仅 `policy=2` 时生效。与发布策略匹配。

```
// 正例
policy = 2;
permission = 0640;

// 反例：权限过大
policy = 2;
permission = 0777;

// 反例：冗余配置
policy = 1;  // 不创建设备节点
permission = 0640;  // 冗余
```

### preload 字段（按需加载）

| 值 | 含义 |
|----|------|
| 0 | 启动时默认加载 |
| 1 | 快启完成后加载 |
| 2 | 按需动态加载 |

### priority 字段

0-200，值越小优先级越高。同 Host 内 priority 小的先加载。默认 100，相同时不保证顺序。

### 驱动私有配置

- 按器件类型/模块分目录，禁止放配置根目录。
- 包含到 `hdf.hcs`。
- `match_attr` 值必须与 `device_info.hcs` 的 `deviceMatchAttr` 一致。
- 字段名用下划线命名法。

```
root {
    sample_config {
        sample_version = 1;
        sample_bus = "I2C_0";
        match_attr = "sample_config";  // 必须与 deviceMatchAttr 一致
    }
}
```

## HCS 宏

内存敏感或跨系统驱动场景用 HCS 宏解析配置：

```c
#include <utils/hcs_macro.h>

#define SAMPLE_CONFIG_NODE HCS_NODE(HCS_ROOT, sample_config)

ASSERT_EQ(HCS_PROP(SAMPLE_CONFIG_NODE, sampleVersion), 1);
```

## HDF 工具

### HdfSbuf 类型

| 类型 | 场景 |
|------|------|
| `SBUF_RAW` | 用户态与内核态通信 |
| `SBUF_IPC` | 进程间通信 |

```c
// 跨用户态/内核态
struct HdfSBuf *data = HdfSBufTypedObtain(SBUF_RAW);

// 进程间
struct HdfSBuf *data = HdfSBufTypedObtain(SBUF_IPC);
```

用完 `HdfSBufRecycle(data)`。

### 日志

定义 `HDF_LOG_TAG`：

```c
#include <hdf_log.h>
#define HDF_LOG_TAG sample_driver

HDF_LOGI("sample driver is initialized");
```

### 返回值检查

HDF 方法有明确错误码，必须检查，用 HDF 错误码：

```c
int32_t SampleDriverInit(struct HdfDeviceObject *deviceObject) {
    int32_t ret;
    if (!HdfDeviceSetClass(deviceObject, DEVICE_CLASS_DISPLAY)) {
        HDF_LOGE("HdfDeviceSetClass failed");
        return HDF_FAILURE;
    }
    ret = InitDiver();
    if (ret != HDF_SUCCESS) {
        HDF_LOGE("init driver is failed");
        return ret;
    }
    return HDF_SUCCESS;
}
```

## OSAL 框架

跨系统驱动必须通过 OSAL 使用操作系统接口（内存/线程/互斥体/自旋锁/信号量/定时器/文件/中断/时间/原子/固件/I/O）：

```c
#include <osal/osal_mem.h>
struct DevHandle *handle = (struct DevHandle *)OsalMemCalloc(sizeof(struct DevHandle));
if (handle == NULL) {
    HDF_LOGE("OsalMemCalloc handle failed");
    return NULL;
}
```

```c
#include <osal/osal_time.h>
void SampleSleep(uint32_t timeMs) {
    OsalMSleep(timeMs);
}
```

## PAL 框架

跨系统驱动必须通过 PAL 使用平台驱动（GPIO/I2C/SPI/UART/RTC/SDIO/EMMC/DSI/PWM/WATCHDOG）：

```c
#include <platform/gpio_if.h>

ret = GpioSetDir(gpio, GPIO_DIR_OUT);
ret = GpioDisableIrq(gpio);
mode = OSAL_IRQF_TRIGGER_RISING | OSAL_IRQF_TRIGGER_FALLING;
ret = GpioSetIrq(gpio, mode, SampleGpioIrqHandler, NULL);
ret = GpioEnableIrq(gpio);
ret = GpioUnSetIrq(gpio);
```

## 检视要点

1. `HdfDriverEntry` 是否实现 Bind/Init/Release 且职责单一。
2. 驱动服务首个成员是否为 `IDeviceIoService`。
3. Bind 中是否有服务接口定义为 NULL。
4. 是否定义 `HDF_LOG_TAG`。
5. HDF 方法返回值是否检查，是否用 HDF 错误码。
6. 跨系统驱动是否用 OSAL/PAL 而非直接系统调用。
7. `.hcs` 中 `match_attr` 是否与 `deviceMatchAttr` 一致。
8. HCS 字段名是否用下划线命名法。
9. `HdfSbuf` 类型是否与通信场景匹配。
10. `permission` 与 `policy` 是否匹配。
11. 驱动私有配置是否分目录、是否包含到 `hdf.hcs`。
12. 内存敏感场景是否用 HCS 宏。
