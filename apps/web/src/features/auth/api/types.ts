/**
 * 员工认证相关的类型。
 * 字段与 `apps/api/API.md`「员工认证」一节保持一致，大小写敏感。
 */

/*
 * 模块补充说明（auth/api/types.ts）：
 * 1. 定义员工角色与权限码两个核心枚举，前端权限判断、菜单过滤、路由 meta 都以此为准；
 * 2. 定义会话相关结构（Session / SessionUser / LoginInput），明确 CSRF 令牌只存内存；
 * 3. 定义门店、公开门店、注册/邀请码注册与找回密码的请求响应类型；
 * 4. 权限码必须与后端 `apps/api/src/modules/shared/roles.ts` 完全一致，否则前后端判定会分歧。
 */
/** 五种员工角色 */
// 角色直接决定权限集合与可访问页面：客房、房务、前台、经理、运维管理员
export type StaffRole = 'housekeeping' | 'room_attendant' | 'front_desk' | 'manager' | 'ops_admin'

/** 权限码，与 `apps/api/src/modules/shared/roles.ts` 完全一致 */
// 采用「资源:动作」命名；联合类型保证页面里写错权限码会编译报错
export type Permission =
  // 查看房间与房态
  | 'room:view'
  // 维护房间（新建/编辑/启停）
  | 'room:manage'
  // 确认清洁等房间状态操作
  | 'room:clean'
  // 查看房型
  | 'roomType:view'
  // 维护房型（含导入导出）
  | 'roomType:manage'
  // 查看预订
  | 'reservation:view'
  // 新建/编辑预订
  | 'reservation:manage'
  // 办理入住与退房
  | 'reservation:operate'
  // 查看员工
  | 'staff:view'
  // 维护员工与签发邀请码
  | 'staff:manage'
  // 查看审计日志
  | 'audit:view'
  // 查看门店信息
  | 'hotel:view'
  // 维护门店与汇率（平台级）
  | 'hotel:manage'
  // 查看营收报表
  | 'report:view'

/**
 * 汇率是「展示层」概念，`MoneyText` 与顶栏币种选择器都依赖 `@/shared/exchange-rates`
 * 里的同一份状态，因此类型定义在那里，这里只做再导出，避免两处字段漂移。
 */
// 再导出汇率类型，使 auth 域的使用方也能从统一入口取到该类型
export type { ExchangeRate } from '@/shared/exchange-rates'

/**
 * 门店（`apps/api/API.md`「多酒店、报表与数据导入导出」）。
 * 每家门店有独立本币，数据按 `hotelId` 隔离；普通员工只能看到所属门店。
 */
// 门店实体：既是登录归属，也是数据隔离与币种/时区的来源
export interface Hotel {
  // 门店主键，作为所有业务数据的隔离键
  id: string
  // 门店名称，登录页与顶栏展示
  name: string
  // 门店地址，门户与门店管理页展示
  address: string
  // 门店时区（IANA），决定「今天」与日期展示口径
  timeZone: string
  /** 门店本币，ISO 4217 */
  // 金额入库币种，汇率只用于展示换算
  currency: string
  // 是否启用：停用后员工无法登录、门户不可访问
  enabled: boolean
}

/** 会话中的员工身份，不含密码与哈希 */
// 服务端返回的用户信息最小集，避免敏感字段进入前端
export interface SessionUser {
  // 员工主键
  id: string
  // 登录用户名
  username: string
  // 展示名
  displayName: string
  // 角色，前端据此计算权限与菜单
  role: StaffRole
  /** 所属门店；`ops_admin` 可跨店切换，其余角色固定为本店 */
  // 用于默认门店上下文，普通员工只有这一家
  hotelId: string
}

/** `POST /auth/login` 与 `GET /auth/session` 的响应 */
// 登录与「恢复会话」共用同一结构，前端只需一套处理逻辑
export interface Session {
  // 当前登录员工
  user: SessionUser
  /** CSRF 令牌，只保存在内存，不写入任何持久化存储 */
  // 写请求必须回传该令牌；存内存可降低 XSS 窃取与残留风险
  csrfToken: string
}

/**
 * 登录请求体。
 * 账号在门店内唯一、跨店可同名，因此 `hotelId` 可选：省略且同名账号存在于多家门店时，
 * 服务端返回 400 `VALIDATION_ERROR`（`fieldErrors.hotelId`「该账号在多家门店存在，请选择门店」）。
 */
// 登录入参：用户名密码必填，门店在跨店同名场景下才需要显式指定
export interface LoginInput {
  // 登录用户名
  username: string
  // 登录密码（仅在传输中短暂存在，前端不做持久化）
  password: string
  // 归属门店 ID，选填；省略时由服务端按用户名唯一性推断
  hotelId?: string
}

/**
 * 公开门店列表项（`GET /public/hotels`），登录页用于选择门店。
 * `enabled` 为 `false` 表示门店已停用：仅 `?includeDisabled=true` 时才会出现在列表里，
 * 登录页仍允许选择它，用来区分「停用门店的运维」与「启用门店的同名账号」。
 */
// 登录前可获取的最小门店信息，不含地址/时区等敏感或无关字段
export interface PublicHotel {
  // 门店主键，登录时作为 hotelId 传入
  id: string
  // 门店名称，下拉框展示
  name: string
  // 是否启用：false 表示门店已停用（仅登录页在特定场景下需要）
  enabled: boolean
}

/**
 * 注册请求体（`POST /auth/register`，公开）。
 * 角色与门店取自邀请码；密码只要求非空，系统不强制复杂度。
 */
// 邀请码驱动注册：角色与门店由邀请码决定，注册者不能自行指定
export interface RegisterInput {
  // 一次性邀请码，24 小时内有效且注册成功即失效
  inviteCode: string
  // 期望的登录用户名
  username: string
  // 初始密码
  password: string
  // 展示名，用于界面显示
  displayName: string
}

/** 找回密码申请（`POST /auth/password-reset/request`，公开） */
// 只需用户名：服务端按账号存在与否决定返回内容（不泄露账号是否存在）
export interface PasswordResetRequestInput {
  // 需要重置密码的用户名
  username: string
}

/**
 * 找回密码申请的响应（`POST /auth/password-reset/request`，公开，固定 202）。
 * - `dev-token`：仅当服务端开启 `PASSWORD_RESET_DEV_TOKEN` 且非生产环境，直接返回可用令牌；
 * - `unavailable`：没有自动交付渠道，必须由门店经理或运维管理员协助重置，前端不得提示「已发送」。
 */
// 用 delivery 区分「可直接重置」与「需人工协助」，前端据此展示完全不同的文案
export interface PasswordResetRequestResult {
  // 交付方式：dev-token 表示开发期直接拿到令牌；unavailable 表示无自动渠道
  delivery: 'dev-token' | 'unavailable'
  /** 仅在 `delivery === 'dev-token'` 时返回，前端直接展示并预填到重置页 */
  // 一次性重置令牌，便于开发/内网环境走通流程
  devToken?: string
}

/** 重置密码（`POST /auth/password-reset/confirm`，公开） */
// 需要用户名 + 令牌 + 新密码三项才能完成重置
export interface PasswordResetConfirmInput {
  // 待重置账号的用户名
  username: string
  // 重置令牌（由申请环节获得，或由管理员线下提供）
  token: string
  // 新密码
  password: string
}
