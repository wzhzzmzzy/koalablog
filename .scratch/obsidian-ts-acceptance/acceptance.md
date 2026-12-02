# Koalablog Obsidian 插件 0.1.11 验收

2026-12-02 在 macOS、Obsidian 1.15.1、Node 22.18.0、pnpm 10.14.0 上实测。对照版本为 PR #70 的 `e1968637e81d0126e98e40f04e0bb63f96452717`（0.1.10）。桌面业务测试使用同一提交的 Astro 服务、独立 SQLite 数据库、临时站主令牌、回环 HTTPS 站点和代理，各次测试使用临时 Vault。

## 设计取舍

站主打开一篇文章时，插件记住服务端正文和版本。同站同篇的标签共享一份可编辑正文。点保存时，插件冻结当时的正文，带上读到的版本号发给服务端。服务端接受后，这次提交成为新的比较基准。在途期间新输入的文字继续留在草稿里。只改路径时使用单独的 PATCH。

这与 **Optimistic Offline Lock（乐观并发控制）** 相似。编辑期间允许另一位作者工作，写回时由服务端原子检查版本。若两人都从第 1 版开始写，先保存的人得到第 2 版，另一位保留自己的草稿并核对差异。[模式原文](https://martinfowler.com/eaaCatalog/optimisticOfflineLock.html)

TanStack Query 可以管理异步写请求，但“服务端已写入、回执丢失”仍要按博客协议核对。这个插件只有手动提交，状态用 TS 联合类型即可完整表达。复用了仓库已有的 Zod 验证接口响应，Undici 负责代理，CodeMirror 提供文本变更，Obsidian 提供编辑、排版和候选搜索。[TanStack Query 的写请求模型](https://tanstack.com/query/latest/docs/framework/react/guides/mutations)

原来分别维护 busy、pending 和 conflict，三者的组合需要调用者自己判断。现在一份草稿只有空闲、发送中、版本冲突、结果未知四种提交状态，是否有文字变动由正文比较得到。改名或移动单个文件时，共用目录项的删除和插入逻辑，其余行以及已展开的目录继续保留。模板展开与站点共用实现。混合换行、在途编辑、站点绑定以及原生编辑器的资源拦截均有可观察的行为，重写保留了这些处理。

## 四组数据对照

每个版本、每个场景各自创建一篇正文为 `base` 的第 1 版文章。代理记录插件发出的 PUT，SQLite 独立读回实际写入。下表列出两版一致的结果。每篇文章的完整路径、前后正文和版本、请求数及草稿快照见[逐次读数](observations.json)。

| 操作 | 插件 PUT | 插件成功写入 | 服务端读回 | 本地草稿 |
| --- | ---: | ---: | --- | --- |
| 选择文字，切到阅读再切回编辑 | 0 | 0 | `base`，第 1 版 | `base`，无黄点 |
| 提交 `first`，代理扣住回执，继续写 `second` 并再次保存 | 1 | 1 | `first`，第 2 版 | `second`，仍待保存 |
| 独立 HTTP 客户端先提交 `other`，插件随后提交 `local` | 1 | 0 | `other`，第 2 版，由另一端写入 | `local`，自动打开版本对照 |
| 提交 `sent`，代理收到服务端响应后断开连接，再写 `later` 并再次保存 | 1 | 1 | `sent`，第 2 版 | 对照面板保留 `sent` 和 `later`，再次保存未发出请求 |

对照面板选择“保留编辑稿”后，本地采用读回的版本作下次提交基准。以上操作均未在 Vault 内生成文章文件。

## 桌面和安装包

| 场景 | 实测结果 |
| --- | --- |
| 原生排版 | 两版均在默认主题及 Things 2.1.20 下通过。七组 Markdown 逐项比较文字位置和尺寸，覆盖标题、引用、行内格式、列表、代码、提示框和表格。排版脚本替换网络读取，两类笔记都经 Obsidian 正常入口打开。外站图片请求和第三方测试代码块执行次数均为 0。 |
| 标签和编辑 | 两版均验证只读标签复用、已编辑和已保存标签保留、本地笔记照常打开、同文双标签共享、不同文章独立。LF、CRLF、CR、混合换行及空正文经过选择和模式切换测试；LF、CRLF 在阅读和编辑模式下直接关闭均无编辑稿提示。混合换行文章经过双标签输入、撤销和保存，原始分隔符按字符读回。 |
| 目录与路径 | 新版单目录 104 项，首批 100 项，目录排在文件前。刷新期间可见行继续存在。模板新建得到私密文章；F2 改名只更新路径和版本，未发布草稿保留；关页可继续编辑、保存或放弃，确认回收后目录移除记录。验证模板选择器、只浏览过的固定标签继续保留、右键新标签、分组、窗口以及 Svelte 网页编辑入口。 |
| 拖拽与兼容 | 实际拖动单篇、含嵌套子目录的目录及根目录目标。目标重名时全部文章保持原路径。关闭 `move-directory` 能力后整目录移动被阻止，单文件 PATCH 仍成功。 |
| 链接和图片 | `[[` 候选来自博客。绝对双链与 Vault 同名时打开博客，相对链接打开本地文章。编辑器和阅读视图都加载了真实粘贴图片，测得自然宽度 1 像素，取回的图片字节与输入相同；匿名读取返回 401。点击网页按钮核对了传给系统浏览器的文章与编辑器 URL。 |
| 代理与站点绑定 | 隔离网络测试覆盖 HTTP、HTTPS、SOCKS5、认证失败、TLS 校验、跨站重定向及连接中断。真实测试博客拒绝了站点标识错误的 PUT，SQLite 中正文和版本保持原值。 |
| 后台下载 | 浏览器以临时站主身份登录，在 Settings → Utilities 点击 Download plugin ZIP，下载名为 `koalablog-obsidian-0.1.11.zip`。整个下载文件与插件构建、Cloudflare 站点中的静态 ZIP 逐字节相同。解压后仅有 `koalablog/main.js`、`koalablog/manifest.json`、`koalablog/styles.css`。 |
| 原位升级 | 先用 0.1.10 保存目录、固定文章和对照栏的工作区，退出后只替换三个插件文件。在同一 Vault 与用户配置目录重启，用原密钥连接；`data.json` 逐字节相同。测试渲染进程在插件加载前信任临时站点证书后，恢复的文章直接读出原文，固定状态、三个视图标识和 `koalablog:open-tree` 均有效。 |

## 可复跑的仓库命令

```sh
pnpm install --frozen-lockfile
pnpm --filter obsidian-koalablog typecheck
pnpm --filter obsidian-koalablog test
pnpm --filter obsidian-koalablog build
pnpm --filter obsidian-koalablog test:layout
KOALA_TEST_THEME=/path/to/Things pnpm --filter obsidian-koalablog test:layout
pnpm test
KOALA_PREVIEW_INTEGRATION=1 pnpm test
pnpm run build:cf
```

严格类型检查和插件测试 13 项通过。仓库默认运行通过 753 项，默认跳过一项本地 Svelte 预览集成测试；开启该开关后 754 项全部通过。Cloudflare 构建通过。

## 产物与已知差异

- 本机交付的后台下载包 `koalablog-obsidian-0.1.11.zip` 为 355,012 字节，SHA-256 为 `9b503c4dbd612b4726f3ecd9072cf54afd873227147c8f7c1182dd5d5ef991c2`。从源码构建时，安装包仍生成在 `plugins/obsidian-koalablog/dist/koalablog-obsidian.zip`。
- 0.1.10 基线包 `baseline-0.1.10.zip` 为 347,047 字节，SHA-256 为 `f542f76a93443e180b4b198cacb631ea96c2edaf7b118b18ad59bbdb7d78dd0d`。两份 ZIP 都在本地交付目录中。
- 新版遇到 HTTP 200 但正文、文章 ID 或版本不符合提交回执要求时，会保留本地稿，要求读回核对。树中的灰色 Svelte 文件可以直接点击进入网页编辑器。
- 桌面实测范围为 macOS 上的 Obsidian 1.15.1 和上述两套主题。未提交正文仍保存在 Obsidian 进程内，强制退出会丢失。
