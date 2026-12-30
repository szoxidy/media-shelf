# shelf-szoxidy（书页与光影）

本文件只记录本仓库特有规则；通用协作、Git 与安全纪律遵循全局指令。

## 定位与入口

- 技术栈：Vue 3 + TypeScript + Vite + Vue Router（hash 模式适配纯静态托管），集成随仓精简托管的 `foliate-js`（`.epub` / `.mobi` / `.azw` / `.azw3` 含 KF8）与 `pdfjs-dist`（`.pdf`）；包管理器仅用 pnpm（`pnpm-lock.yaml`）。
- 线上入口：`https://shelf.szoxidy.com/`（海外 Vercel + 国内腾讯云 1Panel 双线同步静态托管；博客仅外链至此）。

| 模块 | 入口 |
| --- | --- |
| 页面路由与主视图 | `src/views/ShelfView.vue`（书架）、`LibraryView.vue`（我的电子书）、`ReadingView.vue`（阅读统计）、`ReaderView.vue`（本地阅读器） |
| 书目展示与元数据优先级 | `src/domain/book-display.ts`、`src/domain/library.ts`（公开书目、自建书目、独立导入电子书与手动编辑字段统一优先级） |
| 电子书渲染与安全沙箱 | `src/vendor/foliate-js/`（钉选上游 MIT 模块）、`src/infrastructure/foliate-runtime.ts`（iOS 16 `groupBy` 兼容、非 HTTPS SHA-1 字体解密兜底、HTML/XHTML/SVG 清洗与 `script-src 'none'` CSP）、`src/composables/useEpubReader.ts` |
| 本地持久化（IDB v5） | `src/storage/database.ts`、`private-books.ts`（`books` 元数据与 `bookFiles` 原件分表，原子事务修复损坏/旧版原件）、`reading-log.ts` |
| 跨设备备份与 E2EE 同步 | `src/domain/sync-crypto.ts`（PBKDF2-SHA256 + AES-256-GCM）、`src/storage/sync-snapshot.ts`（仅含元数据/记录/进度，严禁触碰 `bookFiles`）、`src/composables/useShelfSync.ts`、`src/components/SyncDialog.vue` |
| 书影音数据（生产 vs 本机） | `data/public-catalog.json`（生产构建 `#shelf-data` 白名单公开目录，含 `src/assets/public-covers/`）；`data/media.json`（仅限 `pnpm dev` 本机私人藏书与 `public/covers/`）；`data/examples.json`（仅示例，严禁混入真实收藏） |
| 封面与元数据提取 | `tools/extract-library.py`（只提取封面与元数据，不复制电子书原件） |
| 构建脚本与白名单检查 | `tools/build-vue.mjs` |

## 常用命令

```bash
pnpm dev         # 本地开发（127.0.0.1）
pnpm test        # 运行 tests/*.test.ts
pnpm typecheck   # vue-tsc --noEmit
pnpm build       # typecheck + node tools/build-vue.mjs（含 public 资源白名单校验）
pnpm preview     # 预览 dist/
pnpm materials   # python tools/extract-library.py
```

## 不可破的红线与契约

- **隐私、原件安全与版权红线**：私人电子书原件仅保存在用户浏览器 IndexedDB（`bookFiles` 分表，兼容旧版 `books.blob`），**严禁**进入源码、公开数据、`public/`、构建产物、Git、同步快照或日志；更新或修复原件必须保证在有效原件安全写入后再移除旧 `blob`；跨设备同步严格走用户自配端到端加密（客户端派密与加解密，服务端零知识且默认不持久化明文口令）。MIT 许可仅覆盖代码，个人感想、外部封面、作品及电子书保留各自权利。
- **公开与本机数据隔离**：`vite.config.ts` 将 `#shelf-data` 在 `pnpm build` 时映射到 `data/public-catalog.json`（且 `publicDir: false`），在 `pnpm dev` 时映射到 `data/media.json`。改动线上公开目录须改 `data/public-catalog.json`；两份数据都只放真实记录，藏书清单只证明「拥有」，未知状态填 `unmarked`，不编造评分、日期或感想。
- **页面与浮层边界**：电子书架、阅读记录、阅读器是独立路由页；只有目录、排版、快速详情、写感想使用浮层，不恢复嵌套阅读弹窗。
- **构建产物保护**：`tools/build-vue.mjs` 会校验 `public/` 资源白名单但不会删除未知文件；不要直接修改 `dist/`。

## 部署与验证边界

- 如后续引入后端能力，优先 Node.js + TypeScript。
- 海外 Vercel 与国内 1Panel 是独立发布线；发布后分别核对两边实际加载的 JS/CSS 产物哈希一致。
