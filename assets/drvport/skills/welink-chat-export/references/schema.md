# 明文库表

库由官方 BAK 重键得到，再按 `SERVERMESSAGEID` 合并。时间列是毫秒数字字符串。

## RecordTab

一条消息一行。查询时优先 `SHOWTEXT`（纯文本）。`CONTENT` 多数以 `<` 开头，是 im body XML；少量以 `{` 开头。

| 列 | 用途 |
|---|---|
| RECORD_ID | 这一次导出里的自增主键。跨次导出会重排，合并时丢掉 |
| SERVERMESSAGEID | 稳定去重键，一次导出内唯一 |
| CLIENTMESSAGEID | 经常为空 |
| CONVERSATION_ID | 会话 |
| PEERNAME / PEERNATIVENAME | 单聊对方 |
| GROUPNAME / GROUPID | 群 |
| ORIGINACCOUNT / TARGETACCOUNT | 发送方 / 接收方账号 |
| SHOWTEXT | 纯文本，给人看 |
| CONTENT | 原始消息体 |
| CONTENTTYPE / RECORDTYPE / MEDIATYPE / REALMSGTYPE | 类型 |
| UTCSTAMP / TIMESTAMP / UTCDATE | 时间。增量水位用 `UTCSTAMP` |
| DELIVERTIME | 可能为空 |
| FILELIST / COMBINEMESSAGEFILELIST / ATTACH_URL | 附件引用 |
| ISDELETE / ISWITHDRAW / ISREAD | 删除、撤回、已读 |
| QUOTE | 引用 |
| SHOWHTML / SHOWTRANSLATE / AUDIOTEXT | 展示或转写 |

其余列（`STATUS`、`SUBMSGTYPE`、`EXTRA`、`SOURCE`、表情和回执相关）原样保留，查询时按需取。

## UserConfigTab

`KEY`、`VALUE`。每次同步用导出包里的内容覆盖。

## export_meta

脚本自己的水位，不来自 WeLink。

| k | 含义 |
|---|---|
| account | 登录账号 |
| last_utcstamp | 已合并消息的最大 `UTCSTAMP` |
| last_sync | unix 秒 |
