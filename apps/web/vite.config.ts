import { fileURLToPath, URL } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  return {
    plugins: [vue()],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      // 联调时由 Vite 代理到后端，避免跨域
      proxy: {
        '/api': {
          target: env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:3000',
          changeOrigin: true,
        },
      },
    },
    build: {
      rollupOptions: {
        output: {
          // 拆分体积较大的依赖，避免单一超大包
          manualChunks: {
            'vue-vendor': ['vue', 'vue-router'],
            'element-plus': ['element-plus'],
          },
        },
      },
      chunkSizeWarningLimit: 800,
    },
    test: {
      environment: 'jsdom',
      include: ['src/**/*.spec.ts'],
      // element-plus 被 vite-node 外置后，其内部 `import AsyncValidator from 'async-validator'`
      // 由 Node 解析到 CJS 版本，默认导出不是构造函数，导致表单校验在测试里静默失效。
      // 内联 element-plus 让 Vite 按其 `module` 字段解析依赖，表单校验才能真实生效。
      server: { deps: { inline: ['element-plus'] } },
    },
  }
})
