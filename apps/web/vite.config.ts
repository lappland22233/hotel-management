/*
 * vite.config.ts —— 前端构建与开发服务器配置
 *
 * 模块职责：
 * 1. 配置 `@` 路径别名，指向 src 目录，避免跨层引用时写一长串相对路径；
 * 2. 开发期把 `/api` 请求代理到后端服务，规避浏览器跨域限制；
 * 3. 构建期做第三方依赖分包，控制单个 chunk 体积；
 * 4. 配置 Vitest 测试环境（jsdom）与包含的测试文件。
 *
 * 该文件只在开发/构建/测试阶段被 Node 执行，不打包进浏览器产物。
 */

// 引入 node:url 工具：fileURLToPath 将 ESM 的文件 URL 转成普通文件系统路径，URL 用于拼接相对地址
import { fileURLToPath, URL } from 'node:url'

// Vue 官方 Vite 插件，负责编译 .vue 单文件组件
import vue from '@vitejs/plugin-vue'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'
// Vite 的 loadEnv：按当前 mode 加载 .env 系列文件中的环境变量
import { loadEnv } from 'vite'
// 从 vitest/config 导入 defineConfig（同时兼容 Vite 与 Vitest 的配置类型，可写 test 字段）
import { defineConfig } from 'vitest/config'

// 使用函数式配置：入参包含当前运行模式（development / test / production 等）
export default defineConfig(({ mode }) => {
  // 读取环境变量：只暴露以 VITE_ 开头的键，与前端 import.meta.env 的可见规则保持一致，避免泄露服务端密钥
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  // 返回实际生效的配置对象
  return {
    // 注册插件：Vue 编译 + Element Plus 模板组件与样式按需引入
    plugins: [
      vue(),
      Components({
        resolvers: [ElementPlusResolver({ importStyle: 'css' })],
        dts: false,
      }),
    ],
    // 模块解析配置
    resolve: {
      // 路径别名表：别名 -> 绝对路径
      alias: {
        // '@' 映射到 apps/web/src，所有业务代码都可写 '@/shared/xxx' 这类稳定引用
        '@': fileURLToPath(new URL('./src', import.meta.url)),
        // 仓库根 contracts：前后端共用的枚举、文案与 DTO 类型
        '@contracts': fileURLToPath(new URL('../../contracts', import.meta.url)),
      },
    },
    // 开发服务器（npm run dev）配置
    server: {
      // 允许 Vite 读取项目根之外的 contracts/ 目录（开发服务器与测试）
      fs: {
        allow: [fileURLToPath(new URL('../..', import.meta.url))],
      },
      // 联调时由 Vite 代理到后端，避免跨域
      proxy: {
        // 所有以 /api 开头的请求走代理规则
        '/api': {
          // 目标后端地址：优先取环境变量 VITE_API_PROXY_TARGET，未配置时回落到本机 3000 端口的默认后端
          target: env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:3000',
          // 改写 Host 头为后端主机，部分后端/网关会校验 Origin 与 Host，保持一致才能通过
          changeOrigin: true,
        },
      },
    },
    // 生产构建配置
    build: {
      // 透传给 Rollup 的打包选项
      rollupOptions: {
        // 产物输出相关配置
        output: {
          // Vue 运行时与路由合并为 vendor；Element Plus 交由 Rollup 按需拆分
          manualChunks: {
            'vue-vendor': ['vue', 'vue-router'],
          },
        },
      },
      // 组件库按需后使用默认 500KB 告警线，不再通过抬高阈值掩盖体积问题
    },
    // Vitest 单元测试配置
    test: {
      // 使用 jsdom 模拟浏览器 DOM，组件测试需要 document / window 等全局对象
      environment: 'jsdom',
      // 只收集 src 下的 *.spec.ts 测试文件，避免误跑其他目录的同名文件
      include: ['src/**/*.spec.ts'],
      // element-plus 被 vite-node 外置后，其内部 `import AsyncValidator from 'async-validator'`
      // 由 Node 解析到 CJS 版本，默认导出不是构造函数，导致表单校验在测试里静默失效。
      // 内联 element-plus 让 Vite 按其 `module` 字段解析依赖，表单校验才能真实生效。
      server: { deps: { inline: ['element-plus'] } },
    },
  }
})
