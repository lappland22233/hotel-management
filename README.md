# 酒店管理系统

单库多酒店：一家门店一个 `hotelId`，运维管理员可跨店，其余角色只访问所属门店。技术栈为 Vue 3、Vite、Vue Router、Element Plus、TypeScript 和 Node.js。住客通过门户查看房型和可售情况，由员工在后台完成预订、入住、退房和清洁恢复。数据范围、报表与导入导出见 [API 规范](apps/api/API.md) 的「多酒店、报表与数据导入导出」。

三组以 `main` 上的本文作为开发基线。接口路径、字段、权限和数据行为以 [API 规范](apps/api/API.md) 为准，前端类型、模拟数据和实际请求都遵循该契约。

## 分工与页面

| 工作组 | 维护目录 | 页面与交付范围 |
| --- | --- | --- |
| 门户组 | `apps/web/src/features/portal/` | `/` 首页、`/rooms` 房型列表、`/rooms/:roomTypeId` 房型详情。负责门户前端及公开查询联调 |
| 登录组 | `apps/web/src/features/auth/` | `/login`、`/register`、`/forgot-password`、`/reset-password` 和 `/403`。负责登录、邀请码注册、找回密码、退出、会话恢复、登录后跳转和前端授权状态 |
| 管理后台组 | `apps/web/src/features/admin/`、`apps/api/` | `/admin/*` 后台前端、全部 Node.js API、数据库设计与迁移。维护接口契约并协调共享代码变更 |

门户组和登录组只负责前端开发。两组向管理后台组提供接口需求，管理后台组实现包括公开查询和员工认证在内的全部服务端接口。

### 门户

- 首页展示酒店简介、房型入口和联系方式。房型页展示图片、床型、设施、入住人数上限和每晚参考价。首版使用门户前端配置提供酒店资料，住客联系酒店预订，由前台录入。
- 日期筛选沿用 API 的 `checkinDate`、`checkoutDate` 和 `guestCount`。页面区分加载中、无匹配房型、所选区间无房和查询失败。分页时，「无房」提示只覆盖已查询且可售结果已知的房型。
- 价格展示币种和「每晚参考价」。选择日期时，按房晚数显示该查询区间的参考总价，文案标明是估算。实际报价与预订以酒店确认为准。

### 登录与会话

- 登录表单提供清晰的字段标签、密码显隐、键盘提交和字段错误。提交期间防止重复点击。凭据错误显示「账号或密码错误」，限流按 `Retry-After` 提示等待。
- 登录组在 `src/features/auth/session.ts` 集中维护会话，向全局路由守卫和管理后台导出会话恢复、退出和角色读取入口。通过会话 API 获取员工与角色，CSRF 令牌保存在内存。
- 多家门店时登录页可选门店，已停用门店也可选；唯一账号无需选择。判定规则以 [API 规范](apps/api/API.md) 的登录说明为准。注册凭一次性邀请码，找回密码使用一次性令牌。
- 未登录访问后台时跳转到 `/login?next=...`。登录成功默认进入 `/admin`。只有当前应用中已注册、员工有权访问的后台路由可作为 `next`。已登录但权限不足时进入 `/403`。读取会话时区分未认证与网络失败。

### 管理后台

| 路由 | 首版用途 |
| --- | --- |
| `/admin` | 房态看板，可按日期、房型、楼层和状态筛选 |
| `/admin/room-types`、`/admin/rooms` | 查询房型和房间，经理维护房型、价格、房间启用与维修状态 |
| `/admin/reservations` | 按状态和入住日期查询，编辑及取消预订 |
| `/admin/reservations/new` | 新建预订 |
| `/admin/stays` | 使用预订查询与操作接口，分配房间、办理入住与退房 |
| `/admin/staff` | 经理与运维管理员工账号及角色（`staff:view`） |
| `/admin/hotels` | 门店与汇率，仅运维（`hotel:manage`） |
| `/admin/reports` | 营收报表，经理与运维（`report:view`） |
| `/admin/audit-logs` | 审计日志，经理与运维（`audit:view`） |

菜单是否显示与侧栏定义一致：`apps/web/src/features/admin/nav.ts` 按上述权限码过滤。直接访问无权限路由时进入 `/403`。

- 前台办理授权范围内的预订、入住、退房和清洁确认。前端按角色展示菜单和操作，服务端校验每次请求的权限、房态与库存。
- 取消预订、退房和停用前说明影响并确认。提交失败保留输入，成功后刷新相关列表和房态，展示服务端给出的最新记录。

## 目录与共享边界

```text
apps/
├── web/
│   ├── index.html
│   ├── vite.config.ts
│   ├── package.json
│   ├── public/
│   └── src/
│       ├── main.ts
│       ├── App.vue
│       ├── assets/
│       ├── features/
│       │   ├── portal/
│       │   ├── auth/
│       │   └── admin/
│       ├── router/
│       ├── shared/
│       └── styles/
└── api/
    ├── API.md
    ├── src/
    │   ├── modules/
    │   │   ├── public/
    │   │   ├── auth/
    │   │   └── admin/
    │   └── db/
    └── migrations/
```

- `web` 是一个 Vue 应用。各组在模块内维护 `views/`、模块路由和布局，按需添加 `components/`、`api/` 和测试。`src/router/` 汇总路由与全局守卫，`App.vue` 承载全局配置和路由出口。门户、登录和后台各自接入对应布局。
- 优先使用各自模块内的业务代码。跨模块共享的请求客户端、通用组件放在 `src/shared/`，全局主题放在 `src/styles/`。后台通过登录组公开的会话入口获取员工状态，共用一份会话。
- 后端按业务模块组织 HTTP 处理、业务逻辑与数据访问。`src/db/` 放连接及运行时配置，`migrations/` 放可排序的数据库迁移。数据库使用 Node 内置 `node:sqlite`，安装与启动见下文「后端运行」。

## 技术、样式与命名

- 开发和 CI 统一使用 Node.js 24 LTS 与 npm。各应用提交自己的 `package-lock.json`，安装用 `npm ci`。Vue 单文件组件使用 `<script setup lang="ts">`，TypeScript 开启 `strict`，使用项目的 ESLint、Prettier 和类型检查配置。
- 变量、函数和 API 字段使用 `camelCase`，组件和类型使用 `PascalCase`，目录及 URL 路径使用 `kebab-case`。业务枚举使用 API 规范中的值。字段名区分大小写，按契约拼写。
- 界面与项目文档采用简体中文，Element Plus 用中文语言包。术语、状态文案、按钮权重、组件模式与无障碍要求统一遵循 [设计规范](docs/design-system.md)；本次审查发现与处置记录见 [2026-12 审查记录](docs/reviews/2026-12-audit.md)。组件内部样式优先用 scoped CSS，颜色、间距、字号和圆角只引用 `src/styles/tokens.css` 中的 token。
- 一套设计语言、两套场景主题：门户与认证使用暖色公共主题，后台使用蓝色运营主题；主题由根元素 `data-surface` 切换，路由 `meta.surface` 决定场景。页面不得写局部主题覆盖或裸色值。
- 业务状态只使用统一状态登记表与 `StatusBadge`，同时显示文案与语义色；房态、预订、清洁和房型可售性不得共用同一套文案。表单用 `ElForm`，日期用 `ElDatePicker`，后台表格和分页用 `ElTable`、`ElPagination`。所有交互保留可见焦点、表单标签和可读的图标按钮名称。
- 内容断点统一为 480 / 768 / 960：门户移动优先，认证为品牌区与表单区并排、960px 以下上下排列；后台窄屏折叠菜单，宽表格只在内容区滚动。异步页面具备统一的加载、空状态、失败反馈和重试入口，并在 360px 视口不产生页面级横向滚动。

## 后端与数据库

- 管理后台组负责校验请求、权限和业务状态。用数据库约束保护账号与房号唯一性、关联有效性及必填字段。库存调整、房间占用和状态更新按 [API 规范](apps/api/API.md#预订与入住) 的事务边界执行。
- 数据库结构演进通过 `apps/api/migrations/` 中按序执行的迁移记录。在本地验证空库初始化和已有数据升级。演示账号与住客数据使用独立的测试数据，凭据仅通过运行环境注入。
- 后端默认开发端口为 3000，读取 `PORT`、`HOTEL_TIME_ZONE` 及数据库连接配置。管理后台组在 `apps/api/.env.example` 记录实际配置项，在后端实现就绪后提供安装、迁移、启动及测试命令。

### 后端运行

```bash
cd apps/api
npm ci
cp .env.example .env   # 按需修改 PORT、数据库路径与演示账号密码
npm run migrate        # 按序执行 migrations 下尚未应用的迁移
npm run seed           # 写入房型、房间与五个角色的演示账号
npm run dev            # 监听 127.0.0.1:3000，启动时自动补齐迁移
npm run type-check
npm test
```

- 仅依赖 Node 24 内置的 `node:sqlite`，无需安装数据库服务。数据文件默认位于 `apps/api/data/hotel.sqlite`，已加入 `.gitignore`。
- 演示账号按角色各一个（经理、前台、保洁、客房服务员、运维管理员），账号与密码来自 `.env` 的 `SEED_*` 变量；真实环境须替换示例值，`NODE_ENV=production` 时种子脚本会拒绝使用 `.env.example` 中的示例密码或缺失必填密码。
- 后端按 `docs/roles-and-permissions.md` 的权限矩阵逐请求校验。角色枚举为 `housekeeping`、`room_attendant`、`front_desk`、`manager`、`ops_admin`，其中 `ops_admin` 为兜底权限。
- 开发代理会保留浏览器的 `Origin`，与后端 `Host` 不同源。因此本地需在 `apps/api/.env` 配置 `TRUSTED_ORIGINS=http://localhost:5173`；生产同源部署保持为空。

## 本地联调与交付

- 前端配置以 `apps/web/.env.example` 为模板。联调使用同源 `/api/v1`，Vite 开发代理默认指向 `http://127.0.0.1:3000`。门户可通过 `VITE_PORTAL_DATA_SOURCE=mock` 使用契约一致的模拟数据，联调时设为 `api`。`VITE_*` 会进入浏览器产物，只放公开配置。
- 后端 `HOTEL_TIME_ZONE` 是服务端默认时区；门户的 `VITE_HOTEL_TIME_ZONE` 必须是 `VITE_HOTEL_ID` 对应门店的 IANA 时区，因为公开库存按门店时区计算。跨时区门店（例如洛杉矶）若沿用上海时区，默认入住日会错一天。演示默认使用 `Asia/Shanghai`。门户的酒店简介和联系方式按前端配置填写，真实环境须配置实际联系方式。api 模式必须同时配置 `VITE_HOTEL_ID` 与 `VITE_HOTEL_TIME_ZONE`，并让 `VITE_HOTEL_NAME`、`VITE_HOTEL_EMAIL` 等静态资料与门店一致；缺失任一项时门户显示配置错误并停止查询，不再回退 `hotel-main`。
- 三组从同一 `main` 基线开发。改动接口字段、语义、权限或共享入口前，先与受影响组对齐，在同一变更中更新契约、类型、模拟数据及对应检查。提交说明注明受影响的路由、接口和验证结果。
- 前端代码就绪后，在 `apps/web` 运行 `npm ci`、`npm run format:check`、`npm run lint`、`npm run type-check`、`npm test` 和 `npm run build`；浏览器回归运行 `npx playwright install chromium && npm run test:e2e`（自动启动临时 SQLite、API 与 Vite，并输出 `playwright-report/`）。`.github/workflows/ci.yml` 执行同样的检查。合入前核对与本次改动相关的页面和接口。

| 验收方 | 交付检查 |
| --- | --- |
| 门户组 | 移动端可浏览房型和联系方式。列表及详情请求采用标准字段，有房、售罄、无匹配、429 与网络失败可区分 |
| 登录组 | 校验错误、登录、邀请码注册、找回密码、权限跳转、刷新恢复、退出、会话过期和 429 提示均可验证。任意外部跳转地址无法作为登录回跳目标 |
| 管理后台组 | 前台完成预订至退房、清洁恢复的全流程，经理可维护基础资料和员工。验证越权拒绝、日期冲突、重复提交和数据库状态一致 |
