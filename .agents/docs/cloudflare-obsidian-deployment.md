# 从零部署 KoalaBlog，用 Obsidian 发布第一篇文章

你需要一台装有桌面版 Obsidian 的电脑、一个能收邮件的邮箱，以及一个新注册的 Cloudflare 账号。博客部署在 Cloudflare 上，关掉电脑后，读者仍能访问。源码可以直接下载，全程无需注册 GitHub 或购买域名。

前四步把博客建好，第五步就能用网页发布已有笔记。想在 Obsidian 里直接编辑博客，再做第六步。插件默认直接连接自己的博客。

## 1. 注册 Cloudflare，开通 R2

打开 Cloudflare 控制台，注册账号并完成邮箱验证。进入 **Storage & databases → R2 → Overview**，按页面提示完成 R2 的订阅开通和结账流程。R2 的标准存储有每月免费额度，超出额度按用量计费。[Cloudflare 控制台](https://dash.cloudflare.com/sign-up) · [R2 开通说明](https://developers.cloudflare.com/r2/get-started/) · [R2 价格](https://developers.cloudflare.com/r2/pricing/)

**R2 用量保护按天生效。** 为减少流量突增带来的费用，新站默认每天允许通过博客公开下载文件 50 万次，允许在后台列出文件或上传文件合计 5 万次。两项分别计数。哪一项用完，KoalaBlog 就会在访问 R2 前拦截该类后续请求，到下一个统计日自动恢复。

建站后可在 **Settings → Object storage** 查看当天用量，调整 **Read limit** 和 **Write limit**。页面上的 `Monthly limits` 指这两项设置，当前版本实际按天计数。Obsidian 私密附件同步不计入这两项限额，已存文件也会占用 R2 存储空间。请在 Cloudflare 控制台查看账号的 R2 总用量和账单。

**请用新建的空 D1 数据库和 KV 命名空间。** 首次建站页面会根据 KV 中的状态判断是否需要初始化，并重建 D1 中的博客数据表。已有博客升级请使用[已有站点升级说明](../../docs/runbooks/explicit-installation-initialization.md)。

## 2. 下载源码，在电脑上安装部署工具

1. 下载并解压 KoalaBlog 源码。浏览器可以直接下载主分支 ZIP。解压后打开能看到 `package.json` 和 `wrangler.toml` 的那一层文件夹。[下载源码 ZIP](https://github.com/wzhzzmzzy/koalablog/archive/refs/heads/main.zip)
2. 安装 Node.js 22 系列的最新补丁版本。macOS 选 `.pkg`，Windows 选适合电脑架构的 `.msi`。安装后重新打开终端；Windows 可以使用「命令提示符」。[Node.js 22 官方安装包](https://nodejs.org/dist/latest-v22.x/)
3. 在源码文件夹里打开终端。macOS 可以在「终端」输入 `cd` 和一个空格，把源码文件夹拖进窗口后按回车；Windows 可以在资源管理器打开源码文件夹，在地址栏输入 `cmd` 后按回车。接下来的命令都在这个窗口里逐行运行。

Node.js 自带的 `npx` 会下载并运行项目指定版本的 pnpm。第一次运行可能要等一会儿。

```sh
node --version
npx --yes pnpm@10.14.0 --version
npx --yes pnpm@10.14.0 install --frozen-lockfile
npx --yes pnpm@10.14.0 exec wrangler login
```

第一条应显示 `v22.x.x`，第二条应显示 `10.14.0`。最后一条会打开浏览器，用第一步的 Cloudflare 账号登录并授权。回到终端，看到登录成功就可以继续。[Wrangler 登录说明](https://developers.cloudflare.com/workers/wrangler/commands/general/#login)

## 3. 给博客取一个部署名称

选一个由小写字母、数字和连字符组成的名称，例如 `my-koalablog`。下一步使用这个名称部署到自己的账号。Wrangler 会根据仓库中的三个绑定创建 KV、D1 和 R2 资源。首次建新站时，如果终端让你选择资源，请选 **Create new**。[Wrangler 自动创建资源说明](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning)

## 4. 部署网站，创建站主账号

在源码文件夹的终端运行下面两条命令。等第一条构建成功，再运行第二条，把网站上传到 Cloudflare Workers。

```sh
npx --yes pnpm@10.14.0 run build:cf
npx --yes pnpm@10.14.0 exec wrangler deploy --name my-koalablog
```

如果 Cloudflare 提示注册 `workers.dev` 子域名，按提示选一个可用的名字。部署完成后，终端会给出类似 `https://my-koalablog.example.workers.dev` 的网址。复制**终端实际输出的 HTTPS 网址**并立即打开，先完成站主注册，再把网址分享给别人。[默认网址说明](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)

新站会自动进入 `/onboarding`。填写 **Blog Title**（博客名称）、**Username**（站主用户名）和 **Password**（至少 6 位），点击 **Submit**。这个页面会为新站建表，创建第一位站主并让你登录。**看到 `/dashboard` 后台，就表示建站完成。** 以后访问站点的 `/login`，用这里设置的用户名和密码登录。

## 5. 用网页发布一篇已有的 Obsidian 笔记

1. 在博客后台打开 **Settings → Utilities → Import files → Choose File**。选择笔记所在的**文件夹**。
2. 在导入列表点 **Deselect All** 取消默认勾选，再只选中要分享的那篇 `.md`，点 **Save**。导入后的文章默认私密。
3. 从后台打开这篇文章的编辑器，点 **More → Make public**。再打开 **More → Copy public link**，用浏览器的无痕窗口访问复制的链接。能在未登录时读到正文，就可以把这个链接发给朋友。

导入会在博客上创建一份副本。之后若要更新读者看到的内容，请编辑博客里的那份文章。

## 6. 在 Obsidian 里直接写博客

### 安装插件

使用桌面版 Obsidian **1.15.1 或更高版本**。在博客后台点 **Settings → Utilities → Download plugin ZIP**，把 ZIP 解压到你日常使用的笔记库的 `.obsidian/plugins/` 文件夹里。如果还没有 `plugins` 文件夹，可以创建一个。macOS 的 Finder 里按 `⌘⇧.` 可显示隐藏的 `.obsidian` 文件夹。

检查解压后的路径为 `你的笔记库/.obsidian/plugins/koalablog/manifest.json`，同一层还有 `main.js` 和 `styles.css`。重新打开 Obsidian，在 **设置 → 第三方插件** 中允许并启用 **Koalablog**。[插件说明](../../plugins/obsidian-koalablog/README.md)

### 授权这台电脑

1. 回到博客后台 **Settings → Account → API tokens**。给令牌取个便于辨认的名字，例如 `obsidian-laptop`，点 **Create → Copy**。完整令牌只显示一次。
2. 在 **Obsidian 设置的密钥库**中新增一项，名称填 `my-blog`，值粘贴刚才复制的令牌。
3. 打开 **Obsidian 设置 → Koalablog**，按下表填写，再点**测试并保存连接**。

| 插件字段 | 怎么填 |
| --- | --- |
| 博客地址 | 第四步得到的 HTTPS 根网址，结尾不要带 `/dashboard` 或 `/login` |
| 站主令牌的密钥名称 | 填上一步取的名称 `my-blog` |
| 代理地址 | 默认留空，直接连接博客。需要代理时填写这台电脑可用的 HTTP、HTTPS 或 SOCKS5 地址 |
| 代理用户名、代理密码的密钥名称 | 只有代理要求认证时才填；密码也先存进 Obsidian 密钥库 |

看到「站主连接已验证」后，点 Obsidian 左侧的**云朵图标**打开博客目录。如果填写了代理且测试失败，请核对代理是否已启动、地址和端口是否正确。

### 写作和发布

- **更新刚才发布的文章**：在云朵目录中打开它，改一行文字，按 `⌘S`（macOS）或 `Ctrl+S`（Windows/Linux）。收到保存成功提示后，刷新刚才的无痕窗口即可看到更新。
- **从零写一篇新文章**：在云朵目录点新建文章图标，写好后保存。新文章默认私密；准备公开时，点文章右上角的「打开网页编辑器」，按第五步设置为公开并复制链接。

云朵目录显示博客里的文章。平时在 Obsidian 本地文件列表里写的其他笔记会留在本机，你可以逐篇决定要导入哪些。
