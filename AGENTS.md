# 书页与光影

- 使用简体中文。此项目是 Vue 3 + TypeScript + Vite 独立静态站点，目标域名 `shelf.szoxidy.com`，博客只链接到这里。
- 包管理器为 pnpm，命令以 package.json 为准；如后续需要服务端，优先 Node.js + TypeScript。继续前看 `docs/handoff.md`，原生原型保留在被忽略的 output 目录。
- `data/media.json` 仅保存可以公开的真实书影音和感想。用户提供的资料仅证明存在藏书，不证明想读或已读；未知状态使用 unmarked，不虚构评分、日期和感想。`data/examples.json` 的示例不得混入真实收藏。
- 电子书仅保存在浏览器 IndexedDB，不能进入源码、公开数据、构建产物或日志。正式私有账号与跨设备同步尚未实现。
- `src/`、`index.html` 是源码；`dist/` 是构建产物。pnpm dev 预览，pnpm test / typecheck / build 验证。tools/extract-library.py 只提取封面和元数据，不复制电子书。构建会检查 public 资源白名单，不删除未知文件。
- 不引入 npm/yarn 锁文件。浏览器验证复用主 Chrome 扩展，确认实际预览内容与当前源码相符。保留原有数据和并发修改，不默认开多个 Agent。
- 主要任务通过 Vue Router 独立页面完成：电子书架、阅读记录、阅读器。目录、排版、快速详情和写感想才使用浮层，不恢复嵌套阅读弹窗。路由采用 hash 模式以适配纯静态托管，首页视图在 `src/views/ShelfView.vue`。
- 开源许可为 MIT，仅覆盖代码；个人感想、外部封面、作品及电子书保留各自权利。提交、推送、公开仓库与域名部署须确认本次授权。
