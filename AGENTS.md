# KoalaBlog 仓库指南

## 需求与领域决策

- 开始分析代码前，先读 [CONTEXT.md](CONTEXT.md) 和与任务相关的 [ADR](docs/adr/)。讨论领域对象时沿用词表中的名称；方案与已有决策冲突时，指出具体 ADR。[领域文档约定](docs/agents/domain.md)
- PRD 和工单保存在本机的 `.scratch/<feature-slug>/`，该目录由 Git 忽略。新建或更新工单时遵循[工单目录和编号约定](docs/agents/issue-tracker.md)，分流时按[五种状态标签](docs/agents/triage-labels.md)填写 `Status:`。

## 实现约定

- 博客页面在 `src/pages/`，后台编辑器入口是 `/dashboard/edit`，组件在 `src/components/editor/`。网页客户端通过 Astro Actions 提交操作，从返回的 `{ data, error }` 处理结果。服务端直接调用 `src/db/` 的 Drizzle 函数，兼顾 D1 和 SQLite。Obsidian 和 CLI 共用 `src/pages/api/sync/` 的 HTTP 接口。
- 网页登录使用服务端 Session，设备使用所属用户签发的 API Token。认证逻辑在 `src/lib/auth/`，请求身份由 `src/middleware.ts` 载入，私密文件和同步操作按 Owner 授权。[认证决策](docs/adr/0011-replace-stateless-jwt-with-kv-sessions.md)
- Markdown 的 YAML frontmatter、标签和双链复用 `src/lib/markdown/` 与 `src/lib/services/markdown-parser.ts`。导入导出组件在 `src/components/io/`，批量操作复用现有接口。保存时保留正文中的 frontmatter，并按[标签规则](docs/adr/0017-normalize-markdown-tags-during-save.md)规范化标签。Post 和 Memo 的集合键通过 `getMarkdownSourceKey()` 获取，文件改名或移动时保留原类别。
- 使用严格 TypeScript 和 Svelte 5 的 `$state`、`$derived`、`$effect`。用 `as const` 定义常量并推导联合类型。先找现有实现；组件超过 400 行或函数超过 100 行时按职责拆分。
- 站点和后台组件使用 Tailwind CSS 4 与 Catppuccin 主题的 CSS 变量。Markdown 正文样式放在 `src/styles/global.css`；Svelte 文章的渲染产物继续由 Worker 使用 UnoCSS 生成样式。[样式决策](docs/adr/0013-use-tailwind-for-static-styles-retain-unocss-for-artifacts.md)
- Svelte 图标从 `@lucide/svelte` 导入，Astro 图标从 `@lucide/astro` 导入，常规 UI 图标使用 `size={20}`。交互控件使用语义化 HTML，纯图标按钮提供 `aria-label`，对话框支持键盘操作和焦点管理。

## 开发与验证

- 使用 Node.js 22 和 [package.json](package.json) 指定的 pnpm 版本，运行 `pnpm install --frozen-lockfile` 安装依赖。
- 本地 D1 和 SQLite 开发分别使用 `pnpm run dev:d1` 和 `pnpm run dev:sqlite`。两个命令都会清理本地开发数据，只用于可重建的环境。升级已有站点时按[安装初始化手册](docs/runbooks/explicit-installation-initialization.md)保留数据库与配置。
- 按改动范围验证：`pnpm run lint` 检查代码，`pnpm test` 跑 Vitest，`pnpm run test:d1` 验证 D1，`pnpm run test:e2e` 验证浏览器流程。插件测试使用 `pnpm --filter obsidian-koalablog test`。[插件开发说明](plugins/obsidian-koalablog/README.md)
- Cloudflare Workers 构建使用 `pnpm run build:cf`。部署新站或安装 Obsidian 插件时，按[从零部署指南](.agents/docs/cloudflare-obsidian-deployment.md)操作。
