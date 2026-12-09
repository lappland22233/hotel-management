<script setup lang="ts">
import { ElConfigProvider } from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'

import PortalLayout from '@/features/portal/components/PortalLayout.vue'

// Element Plus 统一使用中文语言包
const locale = zhCn
</script>

<template>
  <ElConfigProvider :locale="locale">
    <PortalLayout />
  </ElConfigProvider>
</template>
