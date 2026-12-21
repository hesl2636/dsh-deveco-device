// flash_config.json（L0 烧录配置）
// 🚨 写入时只保留下方 JSON 主体，删除本注释头——JSON 不支持注释，带注释会解析失败
// 通用字段：
//   {{chip}}              = 芯片型号
// JLink 字段（flash_method=jlink 时用）：
//   {{jlink_device}}      = JLink 目标设备名（由 §前置条件 从 JLink 设备数据库检测）
//   {{jlink_path}}        = JLink.exe 路径（由 §前置条件 检测，WSL 侧路径）
//   {{ram_base}}          = RAM 起始地址（从设备数据库提取）
//   {{ram_size}}          = RAM 大小（从设备数据库提取）
// 厂家工具字段（flash_method=其他 时用）：
//   {{tool_path}}         = 厂家烧录工具 exe 路径（Linux/Windows/UNC 任一格式，工具自动归一）
//   {{tool_args}}         = 参数模板（{PORT}=串口 {CHIP}=芯片 {FW}=固件 Windows 路径 {LOG}=日志 {ERASE}=擦除方式）
//   {{success_pattern}}   = 成功标志（字面匹配，如 RESULT:1）
//   {{enter_boot_prompt}} = 进 boot 的人工操作说明（无需则删该字段整行）
//   {{firmware_format}}   = "hex"（非零基址芯片）| "bin"（零基址直烧）
//   {{port}}              = 串口设备（如 COM3，缺省自动检测）
// 可选字段（按厂家工具补）：
//   integrity_files = 运行时文件清单（缺文件时静默失败，相对 tool 目录）
//   error_patterns  = 失败详情提取正则，默认 ["RESULT:\\d","ERROR_MESSAGE:.+"]

{
  "chip": "{{chip}}",
  "jlink_device": "{{jlink_device}}",
  "jlink_path": "{{jlink_path}}",
  "ram_base": "{{ram_base}}",
  "ram_size": "{{ram_size}}",
  "tool": "{{tool_path}}",
  "tool_args": "{{tool_args}}",
  "erase": "sector",
  "success_pattern": "{{success_pattern}}",
  "error_patterns": ["RESULT:\\d", "ERROR_MESSAGE:.+"],
  "retry": 5,
  "retry_interval": 3000,
  "enter_boot_prompt": "{{enter_boot_prompt}}",
  "firmware_format": "{{firmware_format}}",
  "port": "{{port}}"
}
