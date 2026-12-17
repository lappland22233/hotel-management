/*
 * env.d.ts —— 前端环境变量与 import.meta 的类型声明补充
 *
 * 模块职责：
 * 1. 引入 Vite 客户端类型（import.meta.env、静态资源导入等）；
 * 2. 为项目自定义的 VITE_* 环境变量补充强类型，避免在业务代码里拼错变量名或误用取值；
 * 3. 声明 ImportMeta 上 env 字段的类型，使 import.meta.env.xxx 具有完整提示与校验。
 *
 * 注意：这里的接口是纯类型声明，编译后不产生任何运行时代码。
 */

// 三斜线引用：加载 Vite 内置的客户端环境类型（含 import.meta.env 基础结构与资源模块声明）
/// <reference types="vite/client" />

// 扩展 Vite 的环境变量类型：所有自定义 VITE_* 变量都必须在此声明，才可被类型系统识别
interface ImportMetaEnv {
  /**
   * 门户数据来源：`mock` 使用符合契约的模拟数据，`api` 调用真实后端。
   * 接口未就绪时用模拟数据开发，联调时切换为真实 API。
   */
  // 门户（客人侧）数据源开关，缺省时按 mock 处理，便于后端未就绪时独立开发
  readonly VITE_PORTAL_DATA_SOURCE?: 'mock' | 'api'
  /** 真实 API 的基础地址，默认走 Vite 代理的 `/api/v1` */
  // 后端接口基地址；线上部署时需要显式配置，否则默认走开发代理路径
  readonly VITE_API_BASE_URL?: string
  // 酒店所在时区（IANA 名称，如 Asia/Shanghai）；日期计算与展示统一按此时区，避免依赖客户端本地时区
  readonly VITE_HOTEL_TIME_ZONE?: string
  // 酒店名称，用于门户页标题、页眉等品牌信息展示
  readonly VITE_HOTEL_NAME?: string
  // 酒店宣传语（slogan），门户页副标题使用
  readonly VITE_HOTEL_TAGLINE?: string
  // 酒店简介文本，门户详情区展示
  readonly VITE_HOTEL_INTRODUCTION?: string
  // 酒店联系电话，展示给客人用于咨询
  readonly VITE_HOTEL_PHONE?: string
  // 酒店联系邮箱，展示给客人用于邮件咨询
  readonly VITE_HOTEL_EMAIL?: string
  // 酒店详细地址，门户联系信息区展示
  readonly VITE_HOTEL_ADDRESS?: string
  // 前台/客服服务时段说明（如 24 小时），用于提示客人可联系的时间范围
  readonly VITE_HOTEL_SERVICE_HOURS?: string
}

// 声明全局 ImportMeta 接口，将上面定义的 env 类型绑定到 import.meta.env 上
interface ImportMeta {
  // 只读的 env 对象，类型为上面扩展后的 ImportMetaEnv
  readonly env: ImportMetaEnv
}
