# 阅读字体

- `reader-serif.woff2`、`reader-sans.woff2` 来源于 Noto Serif SC / Noto Sans SC 可变字体，保留可变字重。
- `reader-wenkai.woff2` 来源于 `lxgw-wenkai-webfont@1.7.0` 的常规字重。
- 生成字符集为 GB2312、拉丁文字及常用标点；没有使用任何私人电子书内容。缺失字形由系统字体补足。
- 子集内部字体族名改为 `Shelf Reader Serif`、`Shelf Reader Sans`、`Shelf Reader Wenkai`。字体适用各自的 SIL Open Font License 1.1，许可文件随构建一起分发；不适用项目代码的 MIT 许可。

复现入口为 `tools/subset-reader-fonts.py`，需要 `fonttools[woff]`。传入两份原始 Noto 字体与该版本文楷 npm 压缩包，不在日常构建中重新生成字体。

来源：[Noto Serif SC](https://github.com/google/fonts/tree/main/ofl/notoserifsc)、[Noto Sans SC](https://github.com/google/fonts/tree/main/ofl/notosanssc)、[霞鹜文楷](https://github.com/lxgw/LxgwWenKai)。
