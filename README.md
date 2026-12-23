# Koalablog

> Self-host bearblog alternative

## Online Vault access for Agents

`koala online` operates on individual Files over HTTPS. It works from an empty directory without Obsidian, a local mirror or a background service. Existing `koala search` searches disk and `koala sync --once` still reconciles a Local Workspace.

### Connect once

1. Use Node.js 22. Run `node bin/koala.mjs online --help` from a checkout. For access from other projects, link the executable and the [Koalablog Online skill](.agents/skills/koalablog-online/SKILL.md) from the repository root into your personal directories. Put `~/.local/bin` on your PATH.
2. Create a dedicated API Token in **Settings → Account → API tokens**. Online commands use the same site handshake as Obsidian and require the site's sole Admin. They only see that Owner's active Files.
3. Set `KOALABLOG_URL` to your HTTPS site URL and supply `KOALABLOG_BEARER_TOKEN` through a private environment. On macOS you can instead add a generic password in Keychain Access with service `koalablog`, account equal to the full site URL without the trailing slash and password equal to the token. Set `KOALABLOG_KEYCHAIN=1` to select it. Keep tokens out of your project and Agent prompts.

```sh
mkdir -p "$HOME/.local/bin" "$HOME/.agents/skills"
ln -s "$PWD/bin/koala.mjs" "$HOME/.local/bin/koala"
ln -s "$PWD/.agents/skills/koalablog-online" "$HOME/.agents/skills/koalablog-online"
export KOALABLOG_URL=https://blog.example.com
koala online ls / --json
```

Check the returned `siteId` and set `KOALABLOG_SITE_ID` to pin subsequent commands to that installation. A mismatch aborts the operation. HTTP is allowed only on loopback for local testing.

### Find and change a File

```sh
koala online ls /notes/ --json
koala online search '架构设计' --prefix /notes/ --limit 10 --json
koala online cat '/notes/项目计划' --json
koala online create '/notes/会议纪要' --json < minutes.md
koala online update '/notes/项目计划' --id 17 --revision 12 --json < edited.md
koala online mv '/notes/项目计划' '/archive/项目计划' --id 17 --revision 13 --json
```

- Search runs in SQLite or D1 on the server. It scans paths and the full saved Markdown or Svelte Source, including frontmatter, using literal substrings with ASCII case folding. Binary attachments and uncommitted edits are excluded. No index or schema migration is needed. Upgrade the site to this version for search support.
- Results include one entry per File and a short excerpt around the first Source match. A path-only match has a null snippet. Omit `--prefix` for the whole Vault. Search accepts up to 256 UTF-16 code units and returns 20 matches by default (maximum 100). For search or listing, pass `nextCursor` as `--cursor` until it is null.
- Use absolute extensionless paths. Plain `cat` streams exact Source. With `--json`, use `file.id` and `file.revision` from the latest read in place of the sample numbers. Updates require a revision. Empty updates require `--allow-empty`. Passing both guards against another File occupying the same path. Moves default to the revision at lookup.
- Create and update take complete UTF-8 Source on stdin. Creates are private Markdown by default. Use `--renderer svelte` when creating Svelte Source. Writes are immediate and return canonical saved Source. Svelte deployment remains a separate Dashboard action.
- With `--json`, failures exit nonzero and write an error object to stderr. On a conflict (409), read the latest File and reconcile before retrying. On an ambiguous network failure, check the remote outcome first.

## LLM-readable content

Two public endpoints are enabled by default, independently of the RSS switch:

- `/llms.txt` lists public Files with their titles and absolute URLs.
- `/llms-full.txt` includes the same Files with their complete Markdown bodies, excluding leading YAML frontmatter. Svelte Files include a title, URL, and a note instead of component source.

Both endpoints list Posts before Memos, newest first within each group, with ties ordered by path. Private and deleted Files are excluded even for signed-in Owners. Responses are generated on request with `Cache-Control: no-store`, so visibility changes apply to subsequent requests. The site title comes from page settings; the description and canonical site URL use the RSS settings, with the site URL falling back to Astro's site URL or the request origin.

## Attachment API from browser pages

`GET`, `PUT`, and `DELETE /api/sync/attachments/<path>` accept either an Owner's API Token or their existing Session cookie. Objects remain scoped to `sync-attachments/<userId>/<path>`; URL paths cannot select a different Owner. Downloads send `Cache-Control: private, no-store` to avoid reusing a cached response after switching accounts.

Same-origin browser pages can use `fetch(url, { method: 'PUT', credentials: 'same-origin', body: bytes })` without creating an API Token. Cookie-authenticated writes require an `Origin` matching the request URL's scheme, host, and port; cross-origin Fetch Metadata is also rejected. Cookie reads may omit `Origin`, as normal same-origin GET requests do. Rejected credentials return 401; rejected origins return 403.

CLI requests continue using `Authorization: Bearer <API Token>` without requiring `Origin`. Any explicit `Authorization` header must authenticate successfully and cannot fall back to a Session. File and manifest sync endpoints remain API Token-only. This does not change the separate Admin-only OSS upload endpoints or the public OSS download route; confidential Attachment payloads still need encryption if their storage keys could be exposed.

## Development

### Upgrading existing installations

Ordinary HTTP requests do not initialize the Template Catalog or migrate legacy Users. Fresh sites still use onboarding. Before serving this release on an older installation, follow the [explicit initialization runbook](docs/runbooks/explicit-installation-initialization.md); select the existing database/configuration and apply schema migrations without resetting data. The `installation:initialize` command is an operator action, not an automatic startup hook or deployment.

### 1. Cloudflare Pages Mode

**For Agent** — Before deploying to Cloudflare, read the [KoalaBlog deployment and Obsidian setup guide](.agents/docs/cloudflare-obsidian-deployment.md).

#### Prerequirments

- Cloudflare Pages / KV / D1
- Node 22+

#### Local prepare

1. add local environment var to `.env` file

```env
DATA_SOURCE=d1
DEPLOY_MODE=cloudflare
CLOUDFLARE_ACCOUNT_ID=<your-cloudflare-account-id>
CLOUDFLARE_DATABASE_ID=<your-cloudflare-d1-id>
CLOUDFLARE_D1_TOKEN=<your-cloudflare-d1-token>
```

2. run local dev scripts

```bash
pnpm i
pnpm run dev:d1
```

### 2. Standalone Mode

#### Prerequirments

- Sqlite3 or alternative
- Node 22+

#### Local prepare

1. add local environment var to `.env` file

```env
DATA_SOURCE=sqlite
SQLITE_URL=file:local.db
```

2. run local dev scripts

```bash
pnpm i
pnpm run dev:sqlite
```
