/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * 门户数据来源：`mock` 使用符合契约的模拟数据，`api` 调用真实后端。
   * 接口未就绪时用模拟数据开发，联调时切换为真实 API。
   */
  readonly VITE_PORTAL_DATA_SOURCE?: 'mock' | 'api'
  /** 真实 API 的基础地址，默认走 Vite 代理的 `/api/v1` */
  readonly VITE_API_BASE_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
