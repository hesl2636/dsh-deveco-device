---
name: "aicdoc-archive"
description: "把 artinchip aicdoc（aicdoc.artinchip.com）文档站整站或指定子树抓下来存成 Markdown。 本站存档在 `docs/refs/aicdoc/`（5341 页）。用 markitdown 做 HTML→MD，脚本负责 WebHelp 正文提取、链接本地化、分片并行。用户说「把 aicdoc 文档下下来」「网页存成 md」「厂商文档归档」 「PPT 里的 HTML 链接存档」「查芯片寄存器/驱动手册」时使用。不用于：单页人工阅读、 需要登录的站点、PDF/Word 转 md。"
placeholder: false
---

# aicdoc-archive（SK-21）— 厂商文档站转 Markdown 归档

真源脚本：`.agents/skills/aicdoc-archive/scripts/aicdoc2md.py`（仓内，随仓走）。
本机 wrapper：`~/.local/bin/aicdoc2md`，按 `HONGMENG_REPO` 或 `~/hongmeng2B` 定位仓。

**已有的存档直接读，不要重爬**：`docs/refs/aicdoc/`，入口 `index.md`，网关清单
`docs/refs/aicdoc/urls.txt`。检索用 `rg "关键词" docs/refs/aicdoc`。

## 为什么这样分工

| 步骤 | 工具 | 理由 |
|---|---|---|
| 抓页面 | `curl`（脚本内） | 静态 WebHelp，直连 200；单页 150 ms |
| 正文提取 | 脚本内置 HTMLParser | 站是 Oxygen WebHelp，正文在 `<div id="wh_topic_body">`；只跟这块的链接就不会跑出这本书 |
| HTML→MD | **微软 markitdown**（`MarkItDown` + `escape_underscores=False`） | 表格能转成 GFM 管道表；pandoc 遇到单元格内列表会退化成 raw `<table>`，体积大 2.6 倍且不可读 |
| 链接本地化 | 脚本 | `.html` → `.md` 相对路径，站外链接与图片 → 绝对 URL |

## 一次性准备依赖

```bash
AICDOC_VENV="${AICDOC_VENV:-$HOME/.local/share/aicdoc-md/venv}"
uv venv "$AICDOC_VENV"
UV_DEFAULT_INDEX=https://pypi.tuna.tsinghua.edu.cn/simple \
  uv pip install --python "$AICDOC_VENV/bin/python" markitdown
```

venv 不进仓（外部依赖）；wrapper 定位见上文（`$HONGMENG_REPO` 间接，本机 wrapper，可覆盖）。

## 三步命令

```bash
# 1) 抓取（只跑一次；结果落 cache + urls.txt，之后重跑全部命中缓存）
aicdoc2md crawl --seeds seeds.txt --cache /path/cache --urls /path/urls.txt

# 2) 转换（可多进程 / 多 agent 分片；--shard I/N，1 起算）
aicdoc2md convert --urls /path/urls.txt --cache /path/cache \
  --out docs/refs/aicdoc --shard 3/16 --workers 4 [--force]

# 3) 校验（缺页 / 空页 / 断链 / raw HTML 残留）
aicdoc2md verify --urls /path/urls.txt --out docs/refs/aicdoc

# 4) 重建导航页
aicdoc2md index --urls /path/urls.txt --seeds seeds.txt --out docs/refs/aicdoc
```

`seeds.txt`：一行一个 URL，`#` 开头为注释。本仓当前来源是 WeLink 收到的
`3745074606Artinchip D线网盘资料链接V3(1)(1).pptx` 里的 21 条 aicdoc 链接，
清单见 `docs/refs/aicdoc/urls.txt`。

## 数据布局

| 路径 | 进 git | 说明 |
|---|---|---|
| `docs/refs/aicdoc/**.md` | 是 | 成品，5341 页，38 MB |
| `docs/refs/aicdoc/index.md` | 是 | 入口页 + 目录概览 + 全部页面清单 |
| `docs/refs/aicdoc/urls.txt` | 是 | 源 URL 清单，`verify` 用它判缺失 |
| `tmp/aicdoc/cache/` | 否 | 抓下来的原始 HTML（399 MB），删了重跑 `crawl` 即可 |

## 分片并行（多 agent）

cache 抓完以后转换是纯本地计算，可安全并行：

- 每个 agent 分到 `--shard I/N`，写不同文件，互不覆盖。
- 每片跑完自报：`写 N, 跳过 M, 失败 K, 缺缓存 D`；`失败`/`缺缓存` 必须为 0 才算过。
- 全局 `verify` 与 `index` 由父代理统一跑一次，不要让每个 agent 各跑一遍。
- **并发上限**：paseo 的 provider 限 `max_parallel_requests=10`，一次并发 ≤ 8 个 agent，
  否则后者 429 中断（2026-10-29 实测：16 并发挂了 10 个）。

## 已知坑

1. **不要爬全站再从 `<body>` 提正文**：站点顶部菜单/面包屑会把别的书全连进来，5350 页变 6693 页噪声。只跟 `wh_topic_body` 内的链接。
2. `Chunk*.html`、`search.html`、`indexTerms.html` 是搜索索引，已在脚本里排除；别当正文存。
3. markitdown 的 `wrap` 选项对本站无效（折行来自源文本），脚本用 `join_soft_wraps()` 合并软换行；代码块与表格行不动。
4. **文件名必须 `unquote` 后落盘**：URL 里的中文是 `%E5%BC%80...`，直接当文件名会让 md 内链指向解码名而断链。路径里的括号要编码成 `%28`/`%29`，否则 Markdown 链接在 `(` 处被截断。
5. markitdown 会把中文路径 percent-encode，脚本在 `clean_md()` 里 `unquote` 还原，否则点击失效（与第 4 条是两个方向，别只改一边）。
6. 图片只改写成绝对 URL，不下载；需要离线看图要另加 assets 逻辑。
7. 站点是 DITA-OT 生成，`<td title="...">` 里塞着 tooltip 全文，脚本的属性白名单会丢掉，别当信息缺失。

## 验收标准

- `verify` 报告：缺失 0、断链 0、raw-html 0；空页数 = 原站导航空壳页（当前 114 个，正常）。
- 抽查三类页面：寄存器表页（表格渲染成管道表）、图片页（`![](...)` 是绝对 URL）、列表页（有序/无序层级正确）。

## 当前存档基线（2026-10-29）

| 指标 | 数值 |
|---|---|
| 页数 | 5341（缺失 0） |
| 体积 | 38 MB |
| raw `<table>` 残留 | 0 |
| 空壳页 | 114（原站如此） |
| 断链 | 1（`[x](irq=POLL)` 是正文文字，源页面如此） |
