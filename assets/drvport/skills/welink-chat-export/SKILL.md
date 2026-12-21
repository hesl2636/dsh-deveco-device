---
name: "welink-chat-export"
description: "导出、增量同步并查询本机华为 WeLink（蓝板 / WeLink PC）聊天记录。用户说「导出 WeLink 聊天」「把微联/Welink 记录导出来」「查 WeLink 聊天记录」「增量同步 welink」「WeLink 明文库」时使用，即使用户没点 skill 名。不用于微信记录、烧录固件，也不用于读取别人的账号。"
placeholder: false
---

# welink-chat-export（SK-24）— 微信之外的 WeLink 聊天记录导出

本机 WeLink PC 把聊天放在 `%APPDATA%\WeLink\appdata\IM\<账号>\history.db`，文件头不是 SQLite。官方 `db_import_export_tools.dll` 能在客户端开着的时候导出 BAK。这个 BAK 是 zip，里面的 `history.db` 仍加密，同包的 `config_private.db` 是这一次导出的 64 位十六进制口令。

用安装目录里的 `wxsqlite.dll` 打开它：把这 64 个字符按 ASCII 原样交给 `sqlite3_key`（不要先 hex 解码，也不要改掉前 16 字节魔数），再 `sqlite3_rekey(NULL, 0)`，得到普通 SQLite。系统自带的 `sqlite3` 打不开这个 BAK。

## 默认结果

明文库：`$HOME/.local/share/welink-export/<账号>/history.sqlite`，权限 `600`。

按 `SERVERMESSAGEID` 合并。这个字段在一次导出里唯一。`RECORD_ID` 每次导出都会从头编号，不能拿来去重。

水位是 `UTCSTAMP` 的最大值。下次同步把它当作 `minTimestamp`（闭区间）。边界上的旧行因为 `SERVERMESSAGEID` 已在库里会被跳过，同毫秒的新行会进来。漏了更早的乱序消息时，用 `sync --full` 整库重导。

## 命令

在本 skill 目录执行。脚本自己找 `/mnt/c/Users/*/AppData/Roaming/WeLink/appdata/logininfo.txt` 和 `C:\Program Files (x86)\WeLink`（均为本机实测安装布局，脚本自动探测，可覆盖）。

```bash
python3 scripts/welink_export.py sync
python3 scripts/welink_export.py sync --full
python3 scripts/welink_export.py status
python3 scripts/welink_export.py query --text 关键词 --limit 30
python3 scripts/welink_export.py query --sql "SELECT UTCSTAMP, PEERNAME, GROUPNAME, SHOWTEXT FROM RecordTab ORDER BY CAST(UTCSTAMP AS INTEGER) DESC LIMIT 20"
```

`sync` 在库已存在时做增量。没有库时自动全量。给用户看结果时优先用 `SHOWTEXT`。`CONTENT` 多半是 im body XML。列说明在 `references/schema.md`。

## 脚本在做什么

不要另写一套解密。`scripts/welink_export.py` 会：

1. 用 32 位 `csc /platform:x86` 编译 `ExportHost.cs` 和 `RekeyHost.cs`。Windows 程序要从 `/mnt/c` 下启动，在 Linux 家目录里直接 exec 会 `Invalid argument`。
2. 调 `Startup`。JSON 是 UTF-8。`welinkDesktopPath` 必须是 `...\Roaming\WeLink\`，末尾保留反斜杠。导出程序把 `appdata/IM/<账号>` 直接接在这个字符串后面，中间不再插斜杠。
3. 解开最新的 `.bak`，用上面的口令重键成明文，按 `SERVERMESSAGEID` 合并。
4. 删掉临时 bak、口令文件和解密中间库。口令只活在这一次导出里，不要写进日志、仓库或 skill。

WeLink 进程开着也能导。导出目录必须事先存在，脚本会自己建。

## 失败时看回调

`errorCode` 12、`InitDbList failed`：桌面路径没有末尾斜杠，或账号目录不在 `appdata/IM/<账号>`。

`file is not a database`：口令被 hex 解码了，或有人先把文件头改成 `SQLite format 3`。保持 BAK 原字节，口令用 64 字符原文。

## 边界

只处理这台机器上已登录账号的本地缓存。附件在 `DownloadFiles` / `ReceiveFiles`，本来就是明文，不进这个库。不要把整段聊天写进仓库或无关日志；用户问到哪段，就查哪段。
