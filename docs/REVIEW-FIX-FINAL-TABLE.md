# 收尾终态表

> 生成物：由 `.drvport/checks/closeout-collect.mjs` 从本轮步骤证据生成，请勿手工编辑；证据变化后重新运行收集器。

## 步骤状态

| 步骤 | 阶段 | 类型 | 状态 | 证据 |
| --- | --- | --- | --- | --- |
| fetch | analysis | 核心 | pass | .drvport/evidence/fetch.json |
| profile | analysis | 核心 | pass | .drvport/evidence/profile.json |
| flash-gate | analysis | 核心 | pass | .drvport/evidence/flash-gate.json |
| kernel-port | analysis | 核心 | pass | .drvport/evidence/kernel-port.json |
| baseline-build | analysis | 核心 | pass | .drvport/evidence/baseline-build.json |
| survey | analysis | 核心 | pass | .drvport/evidence/survey.json |
| osapi-scan | analysis | 核心 | pass | .drvport/evidence/osapi-scan.json |
| baseline-green | analysis | 核心 | pass | .drvport/evidence/baseline-green.json |
| target-red | analysis | 核心 | pass | .drvport/evidence/target-red.json |
| osapi-map | migration | 核心 | pass | .drvport/evidence/osapi-map.json |
| adapt-layer | migration | 核心 | pass | .drvport/evidence/adapt-layer.json |
| goal | migration | 核心 | pass | .drvport/evidence/goal.json |
| driver-port | migration | 核心 | pass | .drvport/evidence/driver-port.json |
| build | validation | 核心 | pass | .drvport/evidence/build.json |
| integrate | validation | 核心 | pass | .drvport/evidence/integrate.json |
| consume | validation | 核心 | pass | .drvport/evidence/consume.json |
| serial | validation | 核心 | pass | .drvport/evidence/serial.json |
| burn | validation | 核心 | pass | .drvport/evidence/burn.json |
| cases | validation | 核心 | pass | .drvport/evidence/cases.json |
| green-compare | validation | 核心 | pass | .drvport/evidence/green-compare.json |
| diagnose | validation | 核心 | pass | .drvport/evidence/diagnose.json |
| handoff | validation | 核心 | pass | .drvport/evidence/handoff.json |
| closeout | validation | 核心 | pass | .drvport/evidence/closeout.json |

## 用例终态

终态取自 `green-compare.final`，并与 `baseline-green` 用例清单、`cases.results` 交叉核对；未变绿的用例见 `rerun-plan.md`。

| 用例 | 终态 | cases | green-compare | 证据 | 限制 |
| --- | --- | --- | --- | --- | --- |
| DMA memcpy 4096 | PASS | PASS | green | .drvport/evidence/cases.json | — |
| PSADC 3-sample voltage | PASS | PASS | green | .drvport/evidence/cases.json | — |
| TSEN single mode temperature | PASS | PASS | green | .drvport/evidence/cases.json | — |
| RTC alarm callback | PASS | PASS | green | .drvport/evidence/cases.json | — |
| Framebuffer screen info | N/A | SKIP | na | — | — |
| Display property update | N/A | SKIP | na | — | — |
| I2C3 bus scan | PASS | PASS | green | .drvport/evidence/cases.json | — |
| I2C3 GT911 chip ID read | N/A | SKIP | na | — | — |
| MTOP one-interval capture | N/A | SKIP | na | — | — |
| PM read-only dump | N/A | SKIP | na | — | — |
| PWM channel status | N/A | SKIP | na | — | — |
| eFuse dump 0..21 | N/A | SKIP | na | — | — |
| Watchdog status | N/A | SKIP | na | — | — |
| Watchdog time-left readback | N/A | SKIP | na | — | — |
| SPI NAND ID via nid | N/A | SKIP | na | — | — |
| SPI NAND partition table via nlist | N/A | SKIP | na | — | — |
| CMU clock readback (aux, no survey driver) | N/A | SKIP | na | — | — |
| ge A/B pair | PASS | PASS | green | .drvport/evidence/green-compare.json | — |
| pwm A/B pair | PASS | PASS | green | .drvport/evidence/green-compare.json | — |
| uart A/B pair | PASS | PASS | green | .drvport/evidence/green-compare.json | — |
| mtop A/B pair | PASS | PASS | green | .drvport/evidence/green-compare.json | — |
| audio A/B pair | PASS | PASS | green | .drvport/evidence/green-compare.json | — |
| display A/B pair | PASS | PASS | green | .drvport/evidence/green-compare.json | — |
| wdt A/B pair | PASS | PASS | green | .drvport/evidence/green-compare.json | — |
| qspi mini-native boot chain | PASS | PASS | green | .drvport/evidence/mini-native.json | — |
| spinand mini-native boot chain | PASS | PASS | green | .drvport/evidence/mini-native.json | — |
| dce (blocked: hardware/SDK) | ENV_LIMITED | SKIP | env_limited | logs/scan/dce-boundary.txt | — |
| cap (blocked: hardware/SDK) | ENV_LIMITED | SKIP | env_limited | logs/scan/cap-boundary.txt | — |
| spi (blocked: hardware/SDK) | ENV_LIMITED | SKIP | env_limited | logs/scan/spi-boundary.txt | — |
| spinor (blocked: hardware/SDK) | ENV_LIMITED | SKIP | env_limited | logs/scan/spinor-boundary.txt | — |
| sdmc (blocked: hardware/SDK) | ENV_LIMITED | SKIP | env_limited | logs/scan/sdmc-boundary.txt | — |
| ve (blocked: hardware/SDK) | ENV_LIMITED | SKIP | env_limited | logs/scan/ve-boundary.txt | — |
| wri (blocked: hardware/SDK) | ENV_LIMITED | SKIP | env_limited | logs/scan/wri-boundary.txt | — |
| i2s (blocked: hardware/SDK) | ENV_LIMITED | SKIP | env_limited | logs/scan/i2s-boundary.txt | — |
| adcim T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| efuse T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| spienc T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| syscfg T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| dvp T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| gpio T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| hrtimer T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| mac T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| qep T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| can T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| ce T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| cir T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| epwm T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| gpai T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| rtp T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
| pm T2 build/integration | PASS | PASS | green | .drvport/evidence/integrate.json | — |
