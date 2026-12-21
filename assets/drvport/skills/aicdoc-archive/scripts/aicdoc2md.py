#!/usr/bin/env python3
"""aicdoc2md —— 把 artinchip aicdoc（Oxygen WebHelp）文档站转成 Markdown。

后端用微软开源 markitdown（HTML -> Markdown），前置做 WebHelp 正文提取与清洗，
后置做链接本地化与版面清理。支持 shard 并行：多个进程/agent 各跑一片，互不覆盖。

子命令
  crawl    从种子 URL 广度优先抓页面到本地 cache，并写出 urls.txt（只跟正文链接）
  convert  读 urls.txt + cache，分片转成 .md（可多进程并行）
  verify   校验产出：缺页、空页、断链、raw HTML 残留

典型用法
  aicdoc2md crawl --seeds seeds.txt --cache CACHE --urls urls.txt
  aicdoc2md convert --urls urls.txt --cache CACHE --out OUT --shard 1/16 --workers 4
  aicdoc2md verify --urls urls.txt --out OUT
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import io
import os
import re
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from urllib.parse import unquote, urljoin, urlparse

# --------------------------------------------------------------------------
# 站点常量
# --------------------------------------------------------------------------
USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) aicdoc2md/1.0'
SKIP_URL = re.compile(r'/(Chunk\d+|search|indexTerms)\.html?$')
MD_LINK = re.compile(r'(!?\[[^\]]*\]\()((?:[^()\s]|\([^()]*\))+)((?:\s+"[^"]*")?\))')

# --------------------------------------------------------------------------
# HTML 正文提取：Oxygen WebHelp 的正文在 <div id="wh_topic_body">
# --------------------------------------------------------------------------
WRAPPER_TAGS = {'div', 'span', 'section', 'main', 'article', 'header', 'footer',
                'nav', 'figure', 'font', 'center'}
ATTR_KEEP = {
    'a': {'href', 'title'},
    'img': {'src', 'alt', 'title', 'width', 'height'},
    'td': {'colspan', 'rowspan'},
    'th': {'colspan', 'rowspan'},
    'ol': {'start', 'type'},
    'code': {'class'},      # 保留语言标记，例如 class="language-c"
    'pre': {'class'},
}


class BodyParser(HTMLParser):
    """抽出 wh_topic_body 内容，去掉 DITA/WebHelp 包装标签与噪音属性。"""

    VOID = {'br', 'img', 'hr', 'meta', 'link', 'input', 'source', 'col',
            'area', 'base', 'embed', 'param', 'track', 'wbr'}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self.depth = 0
        self.started = False
        self.done = False
        self.buf: list[str] = []
        self.skip_label = False
        self.pre_depth = 0

    # -- 工具 --
    def _emit(self, tag: str, attrs) -> None:
        keep = ATTR_KEEP.get(tag)
        if keep is None:
            self.buf.append(f'<{tag}>')
            return
        parts = []
        for k, v in attrs:
            if k in keep and v is not None:
                if tag == 'code' and k == 'class':
                    if 'language' not in v and not re.match(r'^(highlight|sourceCode)', v):
                        continue
                parts.append('%s="%s"' % (k, v.replace('"', '&quot;')))
        self.buf.append('<%s%s>' % (tag, (' ' + ' '.join(parts)) if parts else ''))

    # -- HTMLParser 回调 --
    def handle_starttag(self, tag, attrs):
        if self.done:
            return
        if not self.started:
            if tag == 'div' and dict(attrs).get('id') == 'wh_topic_body':
                self.started = True
                self.depth = 1
            return
        if tag == 'div':
            self.depth += 1
            return
        if tag in WRAPPER_TAGS:
            return
        if tag == 'pre':
            self.pre_depth += 1
        if tag == 'a' and str(dict(attrs).get('href', '')).startswith('http://aicdocco/'):
            self.skip_label = True     # "Edit online" 之类的编辑链
            return
        self._emit(tag, attrs)

    def handle_startendtag(self, tag, attrs):
        if not self.started or self.done or tag in WRAPPER_TAGS:
            return
        self._emit(tag, attrs)

    def handle_endtag(self, tag):
        if not self.started or self.done:
            return
        if tag == 'div':
            self.depth -= 1
            if self.depth == 0:
                self.done = True
            return
        if tag in WRAPPER_TAGS or tag in self.VOID:
            return
        if tag == 'pre' and self.pre_depth:
            self.pre_depth -= 1
        if tag == 'a' and self.skip_label:
            self.skip_label = False
            return
        self.buf.append(f'</{tag}>')

    def handle_data(self, data):
        if not self.started or self.done or self.skip_label:
            return
        if self.pre_depth or data.strip():
            self.buf.append(data)

    def handle_entityref(self, name):
        if self.started and not self.done and not self.skip_label:
            self.buf.append(f'&{name};')

    def handle_charref(self, name):
        if self.started and not self.done and not self.skip_label:
            self.buf.append(f'&#{name};')


def split_body(html: str) -> str:
    p = BodyParser()
    p.feed(html)
    return ''.join(p.buf)


def page_title(html: str) -> str:
    m = re.search(r'<title>(.*?)</title>', html, re.S)
    if not m:
        return ''
    t = re.sub(r'<[^>]+>', '', m.group(1))
    return re.sub(r'\s+', ' ', t).strip()


# --------------------------------------------------------------------------
# 抓取
# --------------------------------------------------------------------------
def url_hash(url: str) -> str:
    return hashlib.sha1(url.encode()).hexdigest()


def cache_path(cache: str, url: str) -> str:
    return os.path.join(cache, url_hash(url) + '.html')


def fetch(url: str, cache: str) -> str:
    p = cache_path(cache, url)
    if os.path.exists(p) and os.path.getsize(p) > 0:
        with open(p, encoding='utf-8', errors='replace') as f:
            return f.read()
    os.makedirs(cache, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=cache)
    os.close(fd)
    r = subprocess.run(['curl', '-sS', '-L', '--compressed', '-m', '45',
                        '--retry', '3', '--retry-delay', '2', '--retry-all-errors',
                        '-A', USER_AGENT, '-o', tmp, '-w', '%{http_code}', url],
                       capture_output=True, text=True)
    if r.stdout.strip() != '200':
        os.unlink(tmp)
        raise RuntimeError('%s %s' % (r.stdout.strip(), url))
    os.replace(tmp, p)
    with open(p, encoding='utf-8', errors='replace') as f:
        return f.read()


def body_links(body: str, base: str) -> list[str]:
    out = []
    for h in re.findall(r'href="([^"]*)"', body):
        if h.startswith(('#', 'mailto:', 'javascript:')):
            continue
        u = urljoin(base, h).split('#')[0]
        p = urlparse(u)
        if p.scheme in ('http', 'https') and p.path.endswith(('.html', '.htm')):
            out.append(u)
    return out


def cmd_crawl(a) -> int:
    seeds = [u.strip() for u in open(a.seeds, encoding='utf-8')]
    seeds = [u for u in seeds if u and not u.startswith('#')]
    seen = set(seeds)
    frontier = list(seeds)
    pages = 0
    errors = []
    with ThreadPoolExecutor(max_workers=a.workers) as ex:
        while frontier:
            def work(u):
                try:
                    return u, fetch(u, a.cache), None
                except Exception as e:            # noqa: BLE001
                    return u, None, str(e)
            nxt = []
            for u, html, err in ex.map(work, frontier):
                if err:
                    errors.append((u, err))
                    continue
                pages += 1
                for l in body_links(split_body(html), u):
                    if SKIP_URL.search(urlparse(l).path):
                        continue
                    if l not in seen and urlparse(l).netloc == urlparse(u).netloc:
                        seen.add(l)
                        nxt.append(l)
            frontier = nxt
            print('抓取 %d 页，队列 %d' % (pages, len(frontier)), file=sys.stderr, flush=True)
    with open(a.urls, 'w', encoding='utf-8') as f:
        f.write('\n'.join(sorted(seen)) + '\n')
    print('完成：%d 页 -> %s' % (len(seen), a.urls), file=sys.stderr)
    for u, e in errors:
        print('  失败 %s %s' % (u, e), file=sys.stderr)
    return 0


# --------------------------------------------------------------------------
# 转换
# --------------------------------------------------------------------------
PATH_ESCAPE = {'(': '%28', ')': '%29', ' ': '%20'}


def link_escape(path: str) -> str:
    for a, b in PATH_ESCAPE.items():
        path = path.replace(a, b)
    return path


def slug_path(url: str) -> str:
    path = unquote(urlparse(url).path).lstrip('/')
    return re.sub(r'\.html?$', '.md', path) or 'index.md'


def rewrite_urls(html: str, page_url: str, url_map: dict[str, str], cur_rel: str) -> str:
    cur_dir = os.path.dirname(cur_rel)

    def fix(m):
        attr, h = m.group(1), m.group(2)
        if h.startswith(('#', 'mailto:', 'javascript:', 'data:')):
            return m.group(0)
        u = urljoin(page_url, h)
        frag = '#' + u.split('#', 1)[1] if '#' in u else ''
        base = u.split('#')[0]
        if base in url_map:
            return '%s="%s%s"' % (attr, link_escape(os.path.relpath(url_map[base], cur_dir or '.')), frag)
        return '%s="%s"' % (attr, u)

    return re.sub(r'(href|src)="([^"]*)"', fix, html)


BLOCK_START = re.compile(r'^(#{1,6} |[-*+] |\d+[.)] |> |\||```|\t| {2,})')
CJK = re.compile(r'[\u3000-\u9fff\uff00-\uffef]')


def join_soft_wraps(md: str) -> str:
    """把空间折行的段落合回一行；不动代码块、表格、列表、标题。"""
    out: list[str] = []
    in_code = False
    for line in md.splitlines():
        if line.lstrip().startswith('```'):
            in_code = not in_code
            out.append(line)
            continue
        if in_code:
            out.append(line)
            continue
        prev = out[-1] if out else ''
        if (line.strip() and prev.strip()
                and not BLOCK_START.match(line) and not BLOCK_START.match(prev)
                and not prev.rstrip().endswith('  ')):
            a, b = prev.rstrip(), line.strip()
            sep = '' if (CJK.match(a[-1]) or CJK.match(b[0])) else ' '
            out[-1] = a + sep + b
        else:
            out.append(line)
    return '\n'.join(out)


def clean_md(text: str, title: str) -> str:
    lines = []
    for line in text.splitlines():
        s = line.strip()
        if not s:
            lines.append('')
            continue
        if re.fullmatch(r'</?(div|span|section|main|article|p|tbody|thead|tr)\b[^>]*>', s):
            continue
        if 'Edit online' in s and '](' in s:
            continue
        lines.append(line)
    md = '\n'.join(lines)
    # 首部 h1 与页头标题重复时去掉
    if title:
        first = re.match(r'\A\s*(#{1,2})\s+(.+?)\s*\n', md)
        if first and first.group(2).strip() == title:
            md = md[first.end():]
    # 本地链接还原中文（markitdown 会 %HH 编码路径）
    def unm(m):
        target = m.group(2)
        if re.match(r'^[a-z]+://', target) or target.startswith('#'):
            return m.group(0)
        return m.group(1) + unquote(target) + m.group(3)
    md = MD_LINK.sub(unm, md)
    md = join_soft_wraps(md)
    md = re.sub(r'^\* ', '- ', md, flags=re.M)
    md = re.sub(r'[ \t]+\n', '\n', md)
    md = re.sub(r'\n{3,}', '\n\n', md).strip()
    return md


_tls = threading.local()


def converter():
    if getattr(_tls, 'inst', None) is None:
        from markitdown import MarkItDown
        _tls.inst = MarkItDown()
    return _tls.inst


def convert_one(url: str, a, url_map: dict[str, str]) -> str:
    rel = url_map[url]
    dst = os.path.join(a.out, rel)
    if os.path.exists(dst) and not a.force:
        return 'skip'
    html = fetch(url, a.cache)
    body = split_body(html)
    body = rewrite_urls(body, url, url_map, rel)
    res = converter().convert_stream(
        io.BytesIO(body.encode('utf-8')),
        file_extension='.html',
        url=url,
        escape_underscores=False,
        bullets="-",
        wrap=False,
    )
    title = page_title(html).split(' - ')[0].strip() or page_title(html).strip()
    body_md = clean_md(res.text_content, title)
    head = []
    if title:
        head.append('# ' + title)
    head.append('> 原文 <%s> ｜ 抓取 %s' % (url, datetime.date.today().isoformat()))
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    tmp = dst + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write('\n\n'.join(head + [body_md]) + '\n')
    os.replace(tmp, dst)
    return 'ok'


def cmd_convert(a) -> int:
    urls = [u.strip() for u in open(a.urls, encoding='utf-8') if u.strip()]
    url_map = {u: slug_path(u) for u in urls}
    if a.shard:
        i, n = (int(x) for x in a.shard.split('/'))
        urls = urls[i - 1::n]
    have = [u for u in urls if os.path.exists(cache_path(a.cache, u))]
    missing = len(urls) - len(have)
    stats = {'ok': 0, 'skip': 0, 'err': 0}
    errs = []

    def work(u):
        try:
            return convert_one(u, a, url_map), u, None
        except Exception as e:                 # noqa: BLE001
            return 'err', u, str(e)

    with ThreadPoolExecutor(max_workers=a.workers) as ex:
        for r, u, e in ex.map(work, have):
            stats[r] += 1
            if e:
                errs.append((u, e))
    print('分片 %s: 写 %d, 跳过 %d, 失败 %d, 缺缓存 %d'
          % (a.shard or 'all', stats['ok'], stats['skip'], stats['err'], missing))
    for u, e in errs[:20]:
        print('  失败 %s %s' % (u, e))
    return 1 if errs or missing else 0


# --------------------------------------------------------------------------
# 校验
# --------------------------------------------------------------------------
def cmd_verify(a) -> int:
    urls = [u.strip() for u in open(a.urls, encoding='utf-8') if u.strip()]
    want = {u: slug_path(u) for u in urls}
    missing, empty, raw_html, broken = [], [], [], []
    for u, rel in want.items():
        p = os.path.join(a.out, rel)
        if not os.path.exists(p):
            missing.append(rel)
            continue
        txt = open(p, encoding='utf-8', errors='replace').read()
        if len(txt) < 200:
            empty.append((rel, len(txt)))
        if '<table>' in txt or '<td>' in txt:
            raw_html.append(rel)
        for m in MD_LINK.finditer(txt):
            t = m.group(2)
            if re.match(r'^([a-z]+:|#|mailto:)', t):
                continue
            t = unquote(t.split('#')[0])
            if not t:
                continue
            tp = os.path.normpath(os.path.join(os.path.dirname(p), t))
            if not os.path.exists(tp):
                broken.append((rel, t))
    print('应有 %d 页 | 缺失 %d | 空页 %d | raw-html %d | 断链 %d'
          % (len(want), len(missing), len(empty), len(raw_html), len(broken)))
    for name, rows in (('缺失', missing[:10]), ('空页', empty[:10]),
                       ('raw-html', raw_html[:10]), ('断链', broken[:10])):
        for r in rows:
            print('  %s: %s' % (name, r))
    return 0 if not (missing or broken) else 1


# --------------------------------------------------------------------------
def cmd_index(a) -> int:
    urls = [u.strip() for u in open(a.urls, encoding='utf-8') if u.strip()]
    url_map = {u: slug_path(u) for u in urls}
    seeds = [u.strip() for u in open(a.seeds, encoding='utf-8') if u.strip() and not u.startswith('#')]
    titles = {}
    for u, rel in url_map.items():
        p = os.path.join(a.out, rel)
        try:
            with open(p, encoding='utf-8') as f:
                first = f.readline().strip()
        except OSError:
            first = ''
        titles[rel] = first[2:].strip() if first.startswith('# ') else os.path.basename(rel)[:-3]

    groups: dict[str, list[str]] = {}
    for rel in url_map.values():
        groups.setdefault(os.path.dirname(rel) or '.', []).append(rel)

    lines = ['# aicdoc.artinchip.com 文档存档', '',
             '来源站 <https://aicdoc.artinchip.com>。用微软 markitdown 转成 Markdown，'
             '生成脚本 `.agents/skills/aicdoc-archive/scripts/aicdoc2md.py`'
             '（skill：`.agents/skills/aicdoc-archive/SKILL.md`）。',
             '', '共 %d 页；源 URL 清单见 `urls.txt`。' % len(url_map), '',
             '## 入口页', '']
    for u in seeds:
        rel = url_map.get(u)
        if rel:
            lines.append('- [%s](%s) — <%s>' % (titles.get(rel, rel), link_escape(rel), u))
    lines += ['', '## 目录概览', '', '| 目录 | 页数 |', '|---|---|']
    for d in sorted(groups):
        if d.count('/') <= 1:
            lines.append('| `%s/` | %d |' % (d, len(groups[d])))
    lines += ['', '## 全部页面', '']
    for d in sorted(groups):
        lines.append('### %s/' % d)
        lines.append('')
        for rel in sorted(groups[d]):
            lines.append('- [%s](%s)' % (titles.get(rel, rel), link_escape(rel)))
        lines.append('')
    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.out, 'index.md'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')
    print('index.md 已写入 %d 页' % len(url_map))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)

    c = sub.add_parser('crawl')
    c.add_argument('--seeds', required=True)
    c.add_argument('--cache', required=True)
    c.add_argument('--urls', required=True)
    c.add_argument('--workers', type=int, default=6)
    c.set_defaults(func=cmd_crawl)

    v = sub.add_parser('convert')
    v.add_argument('--urls', required=True)
    v.add_argument('--cache', required=True)
    v.add_argument('--out', required=True)
    v.add_argument('--shard', help='I/N，1 起算，例如 3/16')
    v.add_argument('--workers', type=int, default=4)
    v.add_argument('--force', action='store_true')
    v.set_defaults(func=cmd_convert)

    x = sub.add_parser('index')
    x.add_argument('--urls', required=True)
    x.add_argument('--seeds', required=True)
    x.add_argument('--out', required=True)
    x.set_defaults(func=cmd_index)

    w = sub.add_parser('verify')
    w.add_argument('--urls', required=True)
    w.add_argument('--out', required=True)
    w.set_defaults(func=cmd_verify)

    a = ap.parse_args()
    return a.func(a)


if __name__ == '__main__':
    sys.exit(main())
