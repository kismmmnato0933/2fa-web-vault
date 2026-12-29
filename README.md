# Worker 2FA · 自托管密码库

> **在自己的 Cloudflare 账号部署**　[打开部署向导](https://kismmmnato0933.github.io/worker-2fa-template/) · [下载离线向导](https://github.com/kismmmnato0933/worker-2fa-template/blob/main/docs/index.html) · [更新与恢复](./docs/operations.md)
>
> 若在线向导尚未启用，请在离线向导页面点击 Download raw file 并用浏览器打开下载的 HTML。先备份，再点击向导中的 Deploy to Cloudflare。不要直接跳过配置生成步骤。

```sh
npx --yes https://github.com/kismmmnato0933/worker-2fa-template/archive/refs/tags/v1.0.0.tar.gz
```

命令行用户请安装 Node.js 22.16 或更高的受支持版本，在新的空目录运行上面的命令。安装和后续更新请使用同一目录。


Worker 2FA 是一个运行在 Cloudflare Workers 上的自托管密码管理器。管理员可以选择邀请注册或公开注册。每位用户都可以独立管理网站账号和动态验证码，也可以将两者关联，在登录网站时从同一页复制密码和验证码。

首次部署需使用全新的 D1 数据库，由[初始化脚本](./migrations/0001_init.sql)一次建表。个人记录在浏览器中加密后写入 Cloudflare D1。访客无需注册即可使用动态验证码工具和密码生成器。

[功能导览](#功能导览) · [本地开发](#本地开发) · [首次部署](#首次部署) · [更新已有部署](#更新已有部署) · [备份与恢复](#备份与恢复) · [开发与测试](#开发与测试)

![账号密码页。左侧可搜索和筛选账号，右侧显示所选账号的用户名、隐藏的密码、关联验证码、网址和备注](./docs/screenshots/vault.png)

## 功能导览

### 在同一页查看密码和验证码

登录后，在 **2FA 管理** 中添加一个网站的验证器，再到 **账号密码 → 添加**，填写网站、用户名和密码，在「关联已有 2FA」中选中刚才的记录。以后搜索网站名称，就能在账号详情中分别复制用户名、密码和当前验证码。

- 账号支持分类、备注和网址。编辑时可以直接生成并填入随机密码。
- 账号与验证器可独立删除。删除账号会保留验证码，删除验证器会让关联账号失去动态码。
- 搜索和筛选在浏览器解锁后进行。若其他设备已修改同一条记录，保存时会提示版本冲突。

### 管理和导入 2FA

![深色模式下的 2FA 管理页。每条记录显示服务、账号、动态码、倒计时和关联账号](./docs/screenshots/authenticator.png)

支持基于时间的 TOTP，可选 SHA-1、SHA-256 或 SHA-512，生成 6 位或 8 位验证码。默认每 30 秒刷新一次，周期可调。不支持基于计数器的 HOTP。

| 手头的资料 | 如何录入 |
| --- | --- |
| Base32 密钥或 `otpauth://totp/` 链接 | 在输入框中粘贴，每行一条 |
| 二维码 | 使用摄像头扫描，或上传、粘贴、拖入截图。图片上限 10 MB |
| Google 验证器迁移码 | 逐张扫描同一批次的迁移二维码，收齐所有分片后再导入 |
| TXT、CSV 或 JSON 文件 | 展开「批量导入文件」。TXT 每行一条，CSV 至少包含 `secret` 列，JSON 使用本系统导出的版本 1 格式 |

文件上限为 2 MB，每批最多 500 条。预览时补全服务名称或账号标签，核对重复项和同名不同密钥的记录，再勾选保存。若中途断网，可在原预览中重试。

<details>
<summary>查看 CSV 示例</summary>

```csv
issuer,account,secret,algorithm,digits,period
Example,demo,GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ,SHA1,6,30
```

示例使用公开测试密钥，请勿用于真实账号。导入面板也提供空白 CSV 模板。

</details>

### 免登录工具

| 在线动态验证码（`/tools/2fa`） | 密码生成器（`/tools/password`） |
| --- | --- |
| ![移动端输入密钥并预览动态码和剩余秒数](./docs/screenshots/totp-tool.png) | ![移动端生成随机密码并选择长度、字符类型和易混淆字符过滤](./docs/screenshots/password-tool.png) |
| 粘贴密钥或扫描二维码，查看倒计时并复制当前验证码。 | 默认生成 20 位密码，可选 4 至 128 位，控制大小写字母、数字和符号，也可排除易混淆字符。 |

临时输入、二维码识别和生成结果都在浏览器中处理。只有主动选择保存并完成登录或解锁后，才能把记录写入个人密码库。使用共享设备时，请留意剪贴板和下载文件。

### 安全设置与用户管理

| 个人安全设置 | 管理后台 |
| --- | --- |
| ![安全设置页，可调整闲置锁定时间、更改主密码和生成新恢复密钥](./docs/screenshots/security.png) | ![管理员查看演示用户的登录验证器状态和账号状态](./docs/screenshots/admin.png) |
| 点击头像进入「安全设置」，修改主密码、管理登录 2FA、重新生成恢复密钥或调整自动锁定时间。 | 管理员可以生成和撤销一次性邀请码、启停普通账号、重置普通用户的登录 2FA，并查看安全记录。 |

**如何切换注册方式？**

进入 **头像 → 管理后台 → 注册与邀请**，点击切换按钮，输入管理员动态验证码确认。设置立即生效，变更会写入安全记录，不影响已有账号或登录会话。

- **邀请注册（默认）**。新用户必须提供有效的一次性邀请码。首个管理员使用建站时生成的认领码创建。
- **公开注册**。访客可直接用用户名和主密码创建普通账号。每个 IP 每 5 分钟最多尝试 10 次。公开期间不会消耗邀请码，切回邀请注册后，仍在有效期内且未使用、未撤销的邀请码可以继续使用。

**登录、锁定和退出有什么区别？**

| 情况 | 下一次访问时需要什么 |
| --- | --- |
| 首次登录、切换账号或登录会话过期 | 用户名和主密码。管理员必须验证 2FA，普通用户可自行启用 |
| 手动锁定、自动锁定、刷新或重新打开网页 | 同一浏览器的登录会话仍有效时，只需主密码 |
| 修改主密码、换发恢复密钥或关闭登录 2FA | 复核主密码，已绑定验证器时还要输入动态码 |
| 退出登录 | 当前会话被撤销，下次需要完整登录。断网时先在本机锁定，联网后可重试退出 |

登录会话自登录成功起有效 **15 天**，解锁不会续期。自动锁定默认 **15 分钟**，可在安全设置中输入 **1 至 1440** 之间的整数，单位为分钟。保存后当前页面立即生效，其他设备刷新或解锁后同步。敏感验证窗口的空闲时限最长为 5 分钟。

> 本文截图来自隔离的本地演示环境。账号、网站记录、密码和验证码仅用于展示。

## 本地开发

本地开发使用 Wrangler 模拟 Worker 和 D1，无需登录 Cloudflare。本文使用 Node.js 26.13.0 和 pnpm 10.34.9 验证，pnpm 版本由 [package.json](./package.json) 指定。

### 1. 安装依赖并启动

首次运行时，从 [wrangler.example.jsonc](./wrangler.example.jsonc) 创建本机配置。已有的 `wrangler.jsonc` 会保留。在项目根目录执行以下命令。如果还未安装 pnpm，可先运行 `npm install -g pnpm@10.34.9`。

```sh
pnpm install --frozen-lockfile
test -e wrangler.jsonc || cp wrangler.example.jsonc wrangler.jsonc
pnpm dev
```

打开 [本地首页](http://127.0.0.1:8787/)。无需创建账号即可试用两个公开工具。

[开发脚本](./scripts/dev.mjs) 会在首次启动时生成 `.dev.vars.local` 和一次性管理员认领码，应用本地 D1 迁移，启动 Vite 监听构建，再由 Wrangler 在 `127.0.0.1:8787` 同时提供页面和 API。改动前端后若浏览器未自动更新，手动刷新即可。

### 2. 创建首个管理员

1. 打开 [本地注册页](http://127.0.0.1:8787/register)，输入首次启动时终端显示的管理员认领码。认领码从站点首次检查起 30 分钟内有效，最迟在生成后 24 小时失效。若尚未创建管理员且认领码过期或遗失，停止开发服务并运行 `pnpm dev --renew-claim`，服务密钥保持不变。
2. 设置用户名和主密码。用户名为 3 至 48 位英文字母、数字、点、下划线或短横线，统一转为小写。主密码长度为 12 至 256 位。
3. 离线保存以 `V1-` 开头的密码库恢复密钥。用外部验证器扫描绑定二维码，输入动态码，再单独保存 8 个一次性备用码。
4. 等验证器刷新到下一组动态码，重新登录。进入 **头像 → 管理后台 → 注册与邀请**，为普通用户创建邀请，或切换为公开注册。

本地数据库位于 `.wrangler/local/`，服务配置位于 `.dev.vars.local`。两者需要配套保留。本地与生产数据库、用户、密钥和认领码互相独立。

开发时始终使用 `http://127.0.0.1:8787`，避免切换到 `localhost` 后浏览器找不到原会话。新增 D1 迁移后可执行 `pnpm db:local`，或重启 `pnpm dev`。

## 首次部署

新用户请优先阅读[部署向导与更新指南](./docs/operations.md)。下方保留手动配置路径，适合已有开发环境的维护者。

以下步骤用于在**自己的 Cloudflare 账号**创建一套新实例。已在维护当前站点的开发者请直接阅读[更新已有部署](#更新已有部署)。

> **先检查部署目标。** [配置模板](./wrangler.example.jsonc) 只含示例值。请在本机的 `wrangler.jsonc` 中填写实际配置，避免将账号、域名或数据库标识写入模板。请勿提交本地配置、凭据、数据库备份或恢复材料。

### 1. 配置 Worker 与域名

准备一个可部署 Workers 并管理 D1 的 Cloudflare 账号。复制模板后，构建前端并登录。若已有本机配置，下面的命令会保留原文件，请先核对部署目标。

```sh
pnpm install --frozen-lockfile
test -e wrangler.jsonc || cp wrangler.example.jsonc wrangler.jsonc
pnpm build
pnpm exec wrangler login
pnpm exec wrangler whoami
```

根据目标账号修改 `wrangler.jsonc`，保留原有 `main`、`assets`、`compatibility_date` 和迁移目录。管理脚本通过 `JSON.parse` 读取配置，请使用严格 JSON，不要添加注释或尾随逗号。

| 字段 | 新实例的设置 |
| --- | --- |
| `account_id` | 填写 `whoami` 显示的目标 Cloudflare 账号 ID |
| `name` | 使用账号内未占用的 Worker 名称，例如 `my-vault` |
| `routes` | 添加自己的域名，例如 `[{"pattern":"vault.example.com","custom_domain":true}]` |
| `workers_dev`、`preview_urls` | 仅使用自定义域名时均设为 `false`。若要先用默认地址，移除 `routes` 并将 `workers_dev` 设为 `true` |
| `d1_databases[0]` | 保留绑定名 `DB`，下一步创建与 `database_name` 同名的数据库，将全零的 `database_id` 替换为创建返回的 UUID。全零的 `preview_database_id` 只用于本地模拟器 |

使用自定义域名时，选择当前 Cloudflare 账号管理的域名，先确认目标主机名没有冲突的 DNS 记录。详见 [Cloudflare 自定义域名说明](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。

### 2. 创建 D1 并初始化表结构

```sh
pnpm exec wrangler d1 create my-vault-db
```

将返回的数据库 UUID 写入现有 `d1_databases[0].database_id`，确保只有一个名为 `DB` 的绑定。若 Wrangler 询问是否自动追加绑定，可选择手动填写。核对目标后执行 [D1 迁移](https://developers.cloudflare.com/d1/reference/migrations/) 和打包预检。

```sh
pnpm exec wrangler d1 migrations apply DB --remote
pnpm exec wrangler deploy --dry-run
```

### 3. 设置服务密钥并发布

在项目根目录执行以下命令，为新实例生成独立的 `VAULT_SECRET`。命令只写入本机的 `.env.production.json`，若文件已存在则停止。将终端显示的一次性管理员认领码单独保存，勿将其写入 Worker 配置。

```sh
pnpm admin init
```

将密钥备份到受控的离机保管库，再把它作为 [Worker Secret](https://developers.cloudflare.com/workers/configuration/secrets/) 随版本发布。不要把密钥文件放进 `public/`、`dist/` 或版本库。

```sh
pnpm exec wrangler deploy --secrets-file .env.production.json
```

### 4. 注册线上管理员并验收

打开新站点的 `/register`，参照[创建首个管理员](#2-创建首个管理员)中的步骤，使用刚保存的线上认领码并绑定外部验证器。若认领码过期或遗失，按[部署指南](./docs/operations.md#首次部署)更换。可按以下步骤检查部署。

- 打开 `/tools/2fa` 和 `/tools/password`，确认访客无需登录即可使用工具。
- 在未登录窗口访问 `/api/v1/session`，应返回 HTTP 401。
- 用测试账号添加一条演示记录，刷新后用主密码解锁，确认记录可读。退出后确认需要重新登录。

## 更新已有部署

请在本机准备与目标环境匹配的 `wrangler.jsonc`。如果更换了开发设备，请先从可信的配置备份恢复该文件，核对 Worker 名称、路由、Cloudflare 账号和 D1 UUID。

常规更新复用已有数据库与服务密钥。在项目根目录检查构建、账号和待执行的迁移。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm exec wrangler whoami
pnpm exec wrangler d1 migrations list DB --remote
pnpm exec wrangler deploy --dry-run
```

如果有新迁移，先备份并记录当前恢复书签，核对迁移内容后再应用。如已启用版本更新功能，请优先使用更新向导，避免手动发布旧副本。

```sh
pnpm exec wrangler d1 time-travel info DB --json
pnpm exec wrangler d1 migrations apply DB --remote
```

确认目标正确后发布，并检查线上版本。

```sh
pnpm exec wrangler deploy
pnpm exec wrangler deployments status
```

不要为日常更新重新生成 `VAULT_SECRET`。直接替换会影响现有用户的登录、找回和验证器校验。

## 备份与恢复

### 三种恢复材料

| 材料 | 谁保管 | 用途 |
| --- | --- | --- |
| 密码库恢复密钥 `V1-…` | 用户本人 | 忘记主密码时解开个人数据密钥。启用登录 2FA 后，找回时还需动态码或备用码 |
| 登录 2FA 一次性备用码 | 用户本人，与恢复密钥分开保存 | 登录验证器不可用时替代动态码，每个只能使用一次 |
| 服务密钥 `VAULT_SECRET` | 部署维护者，与 D1 备份分开保存 | 校验派生凭据并保护系统登录验证器。恢复数据库时必须匹配对应版本 |

**主密码和恢复密钥都丢失时，若没有已解锁设备，管理员无法解密原有记录。** 更改主密码、完成找回或重新生成恢复密钥后，请立即保存新密钥。

### 常见问题

| 情况 | 处理方法 |
| --- | --- |
| 忘记主密码 | 打开站点的 `/recover`，输入用户名和恢复密钥，按提示完成验证并设置新主密码 |
| 普通用户丢失验证器和全部备用码 | 由管理员核实身份，在「管理后台 → 用户管理」中重置登录 2FA，随后由用户重新绑定 |
| 管理员丢失验证器和全部备用码 | 由有权操作目标 D1 的维护者使用下方命令重置。下次登录必须重新绑定 |
| 注册提示邀请码无效 | 核对本地与线上环境，确认邀请未过期、未使用、未撤销。已有管理员时请从管理后台邀请普通用户 |
| 动态码无法通过 | 检查设备时间、算法、位数和周期。刚用于绑定或登录的动态码不能重复提交，请等待下一组 |

以下命令只用于管理员应急重绑。按环境选择一条执行，替换小写用户名和数据库 UUID。重置会撤销该管理员的会话、登录验证器及备用码，保留密码库密文。

```sh
# 本地
pnpm admin reset-2fa --local admin_username

# 线上
pnpm admin reset-2fa --remote admin_username YOUR_DATABASE_UUID
```

### 2FA 导出与整库恢复

**2FA 管理 → 备份** 需要复验主密码。下载的 JSON 分卷含有明文 TOTP 种子，持有文件的人可以生成验证码。请在可信设备上下载所有分卷，核对卷数和总条数，妥善加密保管。该导出不包含网站账号和密码。

整库恢复需要 D1 备份和对应版本的服务密钥。先暂停写入并记录现场书签，参照 [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) 在隔离环境中验证恢复结果。正式开放前撤销历史会话，核对曾被停用的账号、已撤销的邀请和已使用的备用码。

## 开发与测试

单个 Cloudflare Worker 同时提供 Vue 3 静态页面和 Hono API。前端使用 TypeScript、Vite 和 Tailwind CSS 4，组件设计参考 [OpenAI Apps SDK UI](https://openai.github.io/apps-sdk-ui/)。浏览器通过同源的 `/api/v1` 访问 Worker，Worker 通过 `DB` 绑定访问 D1。

| 路径 | 主要内容 |
| --- | --- |
| [web/](./web/) | 页面、路由、锁定计时、相机识别和浏览器端密码库状态 |
| [worker/](./worker/) | 登录、权限、会话、版本校验、密文存取与管理 API |
| [shared/](./shared/) | 加密封装、验证码、批量解析、密码生成和锁定时长校验 |
| [migrations/](./migrations/) | 首版数据库结构、管理员应急重置、注册设置及部署状态 |
| [scripts/](./scripts/) | 本地启动、管理员命令、临时 D1 集成测试和浏览器测试 |
| [tests/](./tests/) | TOTP 标准向量、备份往返、生成器与加密逻辑测试 |

按改动范围选择命令。开发和测试使用项目内的 Wrangler。

| 命令 | 用途 |
| --- | --- |
| `pnpm dev` | 应用本地迁移，监听构建并启动本地服务 |
| `pnpm db:local` | 只应用本地 D1 迁移 |
| `pnpm check` | 检查 TypeScript 和 Vue 类型 |
| `pnpm test` | 运行单元测试 |
| `pnpm test:integration` | 用临时 D1 和 Worker 验证权限、会话、恢复与并发写入 |
| `pnpm test:browser` | 先构建，再用本机 Chrome、临时用户配置和临时 D1 验证主要交互 |
| `pnpm build` | 类型检查并构建静态资源至 `dist/` |
| `pnpm preview` | 在已初始化本地密钥和数据库的环境中预览构建产物 |

### 数据保护边界

浏览器使用 PBKDF2-HMAC-SHA256（600,000 次）和 HKDF 派生登录凭据及包裹密钥。每条记录使用 AES-256-GCM 加密，认证数据包含用户 ID、记录 ID 和版本。并发更新使用版本检查，发现冲突时保留服务器上的新版本。实现见 [shared/crypto.ts](./shared/crypto.ts)。

- 正常保存时，主密码、个人恢复密钥和网站凭据明文不会随请求上传。服务器能看到系统用户名、角色、记录 ID、密文长度、时间和版本。派生的认证凭据仍需保密，不要记录请求体。
- 本站登录验证器由 Worker 校验，其种子在服务端加密保存。用户托管的第三方 TOTP 种子与其他密码库条目一起在浏览器加密。
- 解锁依赖可信的前端和浏览器环境。同一密码库同时保存网站密码和对应 TOTP 时，已解锁设备被控制可能导致两者一起泄露。请把本站登录验证器保存在独立设备或应用中。
