/*
 * eslint.config.js —— 前端工程 ESLint 扁平配置（Flat Config）
 *
 * 模块职责：
 * 1. 声明需要参与静态检查的文件范围，以及不参与检查的产物目录；
 * 2. 组合基础 JS 推荐规则、Vue 必需规则、TypeScript 推荐规则；
 * 3. 关闭与 Prettier 冲突的格式类规则，让格式化只由 Prettier 负责；
 * 4. 针对本项目情况对个别规则做覆盖（例如允许单词组件名）。
 *
 * 说明：本文件只在开发期（lint 命令、编辑器插件）执行，不参与运行时构建。
 */

// 引入 ESLint 官方推荐的 JS 基础规则集（no-undef、no-unused-vars 等）
import js from '@eslint/js'
// 引入 Vue 官方的 Prettier 跳过格式化配置，用于关闭所有纯格式类规则，避免 lint 与 Prettier 互相打架
import skipFormatting from '@vue/eslint-config-prettier/skip-formatting'
// 引入 Vue + TypeScript 的配置工厂与推荐规则集（同时支持 .vue 单文件组件里的 TS 解析）
import { defineConfigWithVueTs, vueTsConfigs } from '@vue/eslint-config-typescript'
// 引入 Vue 官方 ESLint 插件，提供模板语法与组件写法相关规则
import pluginVue from 'eslint-plugin-vue'

// 导出扁平配置数组：使用 Vue + TS 的工厂函数包装，才能正确解析 .vue 文件中的 <script lang="ts">
export default defineConfigWithVueTs(
  // 第 1 段：待检查文件范围。只检查 TS / MTS / TSX / Vue，纯 JS 与 JSON 等不在此列
  {
    name: 'app/files-to-lint',
    files: ['**/*.{ts,mts,tsx,vue}'],
  },

  // 第 2 段：忽略目录。构建产物、依赖目录、覆盖率报告不需要 lint，可显著提速
  {
    name: 'app/files-to-ignore',
    ignores: ['**/dist/**', '**/node_modules/**', '**/coverage/**'],
  },

  // 第 3 段：JS 推荐规则（未定义变量、重复声明、不可达代码等问题尽早暴露）
  js.configs.recommended,
  // 第 4 段：Vue「essential」规则集 —— 只包含正确性相关的必需规则，不含风格偏好
  pluginVue.configs['flat/essential'],
  // 第 5 段：TS 推荐规则集 —— 覆盖类型相关的最佳实践与常见陷阱
  vueTsConfigs.recommended,
  // 第 6 段：关闭格式化类规则，格式统一交给 Prettier，避免两套工具反复报错
  skipFormatting,

  // 第 7 段：项目自定义覆盖项，放在最后以便覆盖上面的规则
  {
    name: 'app/rules',
    // 规则覆盖表：key 为规则名，value 为级别或配置
    rules: {
      // 关闭「组件名必须是多个单词」的限制：本项目视图命名（如 App.vue）沿用脚手架约定，逐个改名成本高且无实际收益
      'vue/multi-word-component-names': 'off',
    },
  },
)
