# 书页与光影 (`media-shelf`)

一个纯静态的个人书影音收藏与浏览器本地 EPUB / MOBI / AZW3 / PDF 阅读器，基于 Vue 3 + TypeScript + Vite 构建。公开展示书影音清单与随笔感想，私人电子书与阅读计时完全留在本地浏览器，无账号系统、无后台上传与第三方统计。

在线体验：[shelf.szoxidy.com](https://shelf.szoxidy.com/)

![书页与光影界面预览](.github/previews/01-shelf-overview.webp)

## 核心功能

### 公开书影音书架（`/#/`）
- 浏览作品封面、简介、作者与主题书单，支持封面墙与图文列表切换及每日推荐轮换。
- 「全部」封面总览按 **书籍 / 电影 / 剧集** 分组展示（每组最多 6 条，桌面 1 行、手机 2 行，超出显示 `查看全部 >` 直达对应分类）；触发搜索、筛选或切换图文列表时自动恢复扁平列表。
- 支持按分类（全部 / 书籍 / 电影 / 剧集 / 札记）、状态（想读 / 在读 / 读过 / 未标记）、主题、关键词筛选，以及按年份（新到旧）、顺序、最近、名称、评分排序；所有筛选条件同步写入 URL 便于分享和前进后退。
- 在作品详情中记录状态、评分（0–10）与感想，支持剧透正文默认收起；新标记保存在当前浏览器本地。
- 兼容 `/?kind=notes&demo=1` 等查询链接，可一键切换示例数据体验完整交互，不污染真实收藏。

### 私人电子书架（`/#/library`）
- 导入本机 `.epub` / `.mobi` / `.azw` / `.azw3`（含 KF8）/ `.pdf`（单文件上限 100 MB；加密 DRM 电子书明确提示拦截），按文件内容 SHA-256 去重并仅存入浏览器 IndexedDB。
- 自动关联公开书目封面与元数据，同名书优先通过副标题、出版年份或原文件名区分不同版本。
- 支持搜索书库、下载原件，以及移出书架与随时恢复。

### 本地阅读器（`/#/read/:bookId`）
- **EPUB / MOBI / AZW3 阅读**：基于随仓精简托管的 [`foliate-js`](src/vendor/foliate-js/UPSTREAM.md)（MIT），支持章节目录定位与进度显示、脚注浮层、6 种护眼配色与跟随系统、自动横屏双栏（宽度 `>= 760px`） / 单页 / 滚动阅读、移动端全页根滚动沉浸体验、触摸滑动翻页、一键“舒适排版”及字号 / 边距 / 行距（150%–210%）/ 字重 / 首行缩进微调；所有 HTML/XHTML/SVG 章节经统一 DOM 清洗与 `script-src 'none'` CSP 隔离渲染。
- **阅读字体与文字整理**：优先使用本机已安装字体，按需加载随站分发的思源宋体、思源黑体与霞鹜文楷（离线或加载失败自动回退系统宋体）；可选英文标点与中西文间距整理，仅影响显示，不改原书且自动保护代码、链接与数学公式 / TeX。
- **PDF 阅读**：基于本地 `pdfjs-dist` 渲染，支持缩放（50%–300%）、适宽 / 适页、双页浏览、夜间护眼暗化与原色切换、方向键 / 滚轮 / 页码跳转与续读记忆。

### 我的阅读（`/#/reading`）与跨设备加密同步
- 打开书籍自动记录本机前台阅读时长与有效阅读字数（支持手动暂停，页面失焦或闲置 5 分钟自动暂停），精确到秒并自动进位为分、小时与天。
- 提供 Bento 概览卡片、热力图（桌面全年、手机默认近 3 个月并支持展开全年与跨年日期选择）、按日查看当天翻阅书目与最近阅读列表；电子书移出后历史阅读统计仍完整保留。
- 支持一键导出/合并导入本地 JSON 备份，以及可选的**端到端加密（E2EE）跨设备同步**：用户自配同步服务地址与口令，在浏览器本地经 PBKDF2-SHA256 派生密钥并以 AES-256-GCM 加密个人标记、感想、阅读记录、续读进度与电子书元数据（服务端零知识，电子书原件始终仅留本机 IndexedDB，永不上传）。

## 界面预览

**书架与手机详情**

![书籍、电影、剧集与移动端作品详情](.github/previews/02-public-catalog.webp)

**EPUB 与 PDF 阅读器**

![EPUB 双页排版与 PDF 阅读器](.github/previews/03-local-reader.webp)

**阅读记录**

![年度阅读热力图与当天阅读记录](.github/previews/04-reading-journal.webp)

截图来自本地生产预览；阅读器使用独立样书，热力图只记录这次试读。

## 快速开始

环境要求：**Node.js >= 22.18**、**pnpm 12**。

```sh
pnpm install
pnpm dev
```

默认在 `http://127.0.0.1:4317` 启动开发预览（端口被占用时会直接报错退出）。

### 常用命令

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 启动本地开发服务器 |
| `pnpm test` | 运行全部自动化单元测试（Node 内置测试运行器） |
| `pnpm typecheck` | 执行 `vue-tsc --noEmit` 全量类型检查（含 `src/`、`tests/`、`tools/`） |
| `pnpm build` | 先做类型检查与公开资源安全校验，再构建 `dist/` 并输出体积报告 |
| `pnpm preview` | 本地预览 `dist/` 生产构建产物 |
| `pnpm materials` | 调用 `tools/extract-library.py` 提取封面与元数据（不复制电子书） |

## 项目结构

```text
data/                   # 公开目录 (public-catalog.json)、本机开发书目 (media.json) 与独立示例 (examples.json)
public/covers/          # 本机开发书目的封面
src/
  config/               # 站点名称、默认域名与主题色配置
  domain/               # 纯业务规则与模型（书目、筛选、推荐、排版、文字整理、计时与热力图）
  storage/              # IndexedDB (v5，元数据 books 与原件 bookFiles 分表) 与 localStorage 存储层
  infrastructure/       # 浏览器与引擎适配（foliate-js 运行时与清洗沙箱、EPUB DOM、PDF 运行时、字体加载）
  vendor/foliate-js/    # 钉选上游 MIT 提交的最小化 foliate-js 阅读引擎模块
  composables/          # 页面与阅读器状态编排
  views/                # 独立路由页面（ShelfView / LibraryView / ReadingView / ReaderView）
  components/           # 公共组件与阅读器子组件 (components/reader/*)
  assets/fonts/         # 随站分发的阅读字体子集与 SIL OFL 许可
tests/                  # 领域、持久化、构建安全与视图回归测试
tools/                  # 生产构建、安全白名单校验与本地素材提取脚本
vercel.json             # Vercel 静态部署、缓存与安全响应头配置
```

## 公开收藏、数据结构与隐私边界

- 生产目录 [`data/public-catalog.json`](data/public-catalog.json) 是线上公开书影音清单的唯一数据源（涵盖书籍、电影与剧集，具体条目以该文件为准）。书籍配有[公版书影和来源说明](data/public-cover-sources.md)，影视使用本站排版的文字封面，不分发片方海报。公开条目均为未标记状态，没有代填的个人评分或感想。
- `pnpm dev` 使用 `data/media.json` 和 `public/covers/` 关联本机书目与电子书版本；它们不进入生产构建。`data/examples.json` 是独立示例。
- 导入的电子书原件仅存于当前浏览器来源的 IndexedDB（`bookFiles` 分表），永不进入源码、仓库、构建产物或同步快照。个人标记、感想、阅读统计与电子书元数据可通过 JSON 备份或可选自托管 E2EE 同步服务跨设备合并，但更换浏览器/设备后仍需保留并按需重新导入电子书原文件。

```json
{
  "items": [
    {
      "id": "my-book",
      "kind": "book",
      "status": "unmarked",
      "title": "真实书名",
      "creator": "作者",
      "tags": ["分类"],
      "summary": "作品简介"
    }
  ]
}
```

- `kind`：`book` / `movie` / `tv`；`status`：`unmarked` / `wish` / `current` / `done`。
- 可选字段：`subtitle`、`publisher`、`year`（字符串）、`cover`、`review`、`date`（真实日期）、`score`（0–10）、`spoiler`、`sourceUrl`、`reviewUrl`、`metadataSource`。
- 禁止填入私有电子书地址或凭据；构建时 [tools/build-safety.ts](tools/build-safety.ts) 会拒绝未知字段、不安全链接、未声明封面以及任何私书文件。

## 构建与部署

### 部署到 Vercel（推荐）
仓库已预置 [vercel.json](vercel.json)（`installCommand: pnpm install --frozen-lockfile`、`buildCommand: pnpm build`、`outputDirectory: dist` 以及分路径缓存与安全响应头）：
1. 在 Vercel 导入本 GitHub 仓库（Framework Preset 自动识别为 Vite）。
2. 如需绑定自定义域名（例如 `https://shelf.szoxidy.com/`），可在环境变量中配置 `SITE_URL=https://你的域名/`，构建会自动同步写入 `canonical`、`sitemap.xml`、`robots.txt` 与 `CNAME`。
3. 路由采用 hash 模式（`/#/`、`/#/library`、`/#/reading`、`/#/read/:bookId`），纯静态托管无需额外配置服务端路由回退。

### 产物安全与按需加载
- 仅部署 `dist/` 目录；已有 `dist/` 经白名单核验后会自动归档至被忽略的 `output/build-history/`，每次构建的产物与体积统计写入 `output/checks/build-summary.json`。
- 电子书架、阅读记录、阅读器按路由分包加载，`foliate-js` / `pdfjs-dist` 引擎仅在打开对应格式文件时按需加载，阅读字体按预览或选择按需加载。

## 素材提取

- `tools/extract-library.py`（依赖 Python 的 `Pillow`、`pypdf`、`pypdfium2`）仅从本机书库读取 EPUB / PDF 元数据与封面及 MOBI 内嵌封面，生成 WebP 与本地清单，不复制电子书。
- `tools/curate-library.py` 用于整理公开展示数据并保留既有状态、评分与感想，不会在构建时自动运行。

## 许可

代码采用 [MIT](LICENSE) 许可；随仓托管的 `foliate-js` 引擎模块遵循其 [MIT 许可](src/vendor/foliate-js/LICENSE)，随站分发的阅读字体遵循各自的 [SIL OFL 许可](src/assets/fonts/README.md)。个人书评感想、作品元数据、图书 / 影视封面与原电子书保留各自权利，开源代码不包含也不授权传播任何电子书文件。
