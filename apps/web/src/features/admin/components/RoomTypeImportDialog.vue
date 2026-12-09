<script setup lang="ts">
/**
 * 房型 CSV 导入弹窗。
 *
 * 流程：选择本地 `.csv`（`FileReader.readAsText`，UTF-8）或直接粘贴 → 本地结构性预检
 * （空内容、行数上限、必需表头）→ 服务端 `dryRun` 校验预览（新建/更新/跳过 + 逐行错误）
 * → 确认导入 → 成功提示并通知父级刷新列表。
 *
 * 前端只做结构性预检，字段是否合法一律以服务端为准；
 * 导入失败保留已填内容，便于修改后重试。
 */
import { ref, watch } from 'vue'
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElTable,
  ElTableColumn,
} from 'element-plus'

import {
  CSV_MAX_IMPORT_ROWS,
  csvHeaderColumns,
  missingCsvColumns,
  validateCsvImport,
} from '@/shared/csv'
import { describeSubmitFailure } from '@/shared/form-errors'
import { importRoomTypes } from '../api/admin-api'
import type { ImportResult } from '../api/types'

const props = defineProps<{
  visible: boolean
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'imported', result: ImportResult): void
}>()

/**
 * 导入前必须存在的表头列。
 * 只校验「结构」：这些字段是新建房型的必填项，缺列则必然整表失败，提前提示更省事。
 */
const REQUIRED_COLUMNS = ['name', 'bedType', 'capacity', 'currency', 'nightlyRateCents']

const fileInput = ref<HTMLInputElement | null>(null)
const fileName = ref('')
const text = ref('')
const reading = ref(false)
const precheckError = ref<string | null>(null)
const errorMessage = ref<string | null>(null)

/** 服务端 dryRun 的预览结果；为 null 表示尚未校验 */
const preview = ref<ImportResult | null>(null)
const previewing = ref(false)
const importing = ref(false)

/** 弹窗每次打开都从干净状态开始，避免带入上一次的预览 */
watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      return
    }
    fileName.value = ''
    text.value = ''
    precheckError.value = null
    errorMessage.value = null
    preview.value = null
    if (fileInput.value) {
      fileInput.value.value = ''
    }
  },
)

/** 内容变化后旧的预览结果失效，必须重新校验 */
watch(text, () => {
  preview.value = null
  precheckError.value = null
  errorMessage.value = null
})

/** 读取本地文件；编码固定 UTF-8，与导出文件一致 */
function handleFileChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  const file = input?.files?.[0]
  if (!file) {
    return
  }
  if (!/\.csv$/i.test(file.name)) {
    precheckError.value = '请选择扩展名为 .csv 的文件'
    fileName.value = ''
    return
  }

  reading.value = true
  precheckError.value = null
  const reader = new FileReader()
  reader.onload = () => {
    text.value = typeof reader.result === 'string' ? reader.result : String(reader.result ?? '')
    fileName.value = file.name
    reading.value = false
  }
  reader.onerror = () => {
    precheckError.value = '文件读取失败，请重试或直接粘贴 CSV 内容'
    fileName.value = ''
    reading.value = false
  }
  reader.readAsText(file, 'utf-8')
}

/** 本地结构性预检：返回可读提示，通过时返回 null */
function precheck(content: string): string | null {
  const basic = validateCsvImport(content)
  if (basic) {
    return basic
  }
  const missing = missingCsvColumns(csvHeaderColumns(content), REQUIRED_COLUMNS)
  if (missing.length > 0) {
    return `CSV 缺少必需的表头列：${missing.join('、')}`
  }
  return null
}

/** 校验预览：调用服务端 dryRun，只校验不写入 */
async function runDryRun(): Promise<void> {
  if (previewing.value || importing.value) {
    return
  }
  const content = text.value
  const localError = precheck(content)
  if (localError) {
    precheckError.value = localError
    preview.value = null
    return
  }

  precheckError.value = null
  errorMessage.value = null
  previewing.value = true
  try {
    preview.value = await importRoomTypes(content, true)
  } catch (error) {
    preview.value = null
    errorMessage.value = describeSubmitFailure(error).message || '校验失败，请稍后重试'
  } finally {
    previewing.value = false
  }
}

/** 确认导入：按同一内容正式写入，成功后通知父级刷新 */
async function confirmImport(): Promise<void> {
  if (importing.value || previewing.value || !preview.value) {
    return
  }
  importing.value = true
  errorMessage.value = null
  try {
    const result = await importRoomTypes(text.value, false)
    ElMessage.success(
      `导入完成：新建 ${result.created} 个、更新 ${result.updated} 个、跳过 ${result.skipped} 行`,
    )
    emit('imported', result)
  } catch (error) {
    // 失败保留内容与预览，用户改完可直接重试
    errorMessage.value = describeSubmitFailure(error).message || '导入失败，请稍后重试'
  } finally {
    importing.value = false
  }
}

function close(): void {
  if (importing.value) {
    return
  }
  emit('close')
}
</script>

<template>
  <ElDialog
    :model-value="props.visible"
    title="导入房型 CSV"
    width="720px"
    :close-on-click-modal="false"
    @update:model-value="(value: boolean) => !value && close()"
  >
    <div class="room-type-import">
      <p class="room-type-import__hint">
        列固定为
        <code
          >id,name,bedType,capacity,currency,nightlyRateCents,enabled,description,amenities,imageUrls</code
        >； <code>amenities</code>、<code>imageUrls</code> 用 <code>|</code> 分隔，<code>id</code>
        留空表示新建。单次最多 {{ CSV_MAX_IMPORT_ROWS }} 行。
      </p>

      <label class="room-type-import__file">
        <span class="room-type-import__file-label">选择本地 CSV 文件（UTF-8）</span>
        <input
          ref="fileInput"
          class="room-type-import__file-input"
          type="file"
          accept=".csv,text/csv"
          :disabled="reading || importing"
          @change="handleFileChange"
        />
      </label>
      <p v-if="fileName" class="room-type-import__file-name">已选择：{{ fileName }}</p>
      <p v-if="reading" class="room-type-import__file-name" role="status">正在读取文件…</p>

      <ElInput
        v-model="text"
        type="textarea"
        :rows="10"
        resize="vertical"
        placeholder="在此粘贴 CSV 内容，或选择本地文件后自动填入"
        :disabled="importing"
        aria-label="房型 CSV 内容"
      />

      <ElAlert
        v-if="precheckError"
        class="room-type-import__alert"
        type="warning"
        :closable="false"
        show-icon
        :title="precheckError"
      />

      <ElAlert
        v-if="errorMessage"
        class="room-type-import__alert"
        type="error"
        :closable="false"
        show-icon
        :title="errorMessage"
      />

      <div v-if="preview" class="room-type-import__preview">
        <p class="room-type-import__summary">
          校验结果（未写入）：新建 <strong>{{ preview.created }}</strong> 个、更新
          <strong>{{ preview.updated }}</strong> 个、跳过 <strong>{{ preview.skipped }}</strong> 行
        </p>

        <div v-if="preview.errors.length > 0" class="room-type-import__errors">
          <p class="room-type-import__errors-title">逐行错误</p>
          <ElTable :data="preview.errors" size="small" row-key="line" border>
            <ElTableColumn prop="line" label="行号" width="90" />
            <ElTableColumn prop="message" label="原因" />
          </ElTable>
        </div>
        <p v-else class="room-type-import__ok">全部数据行都通过了校验</p>
      </div>
    </div>

    <template #footer>
      <ElButton :disabled="importing" @click="close">取消</ElButton>
      <ElButton
        :loading="previewing"
        :disabled="importing || reading || !text.trim()"
        @click="runDryRun"
      >
        校验预览
      </ElButton>
      <ElButton
        type="primary"
        :loading="importing"
        :disabled="previewing || reading || !preview"
        @click="confirmImport"
      >
        确认导入
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.room-type-import {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.room-type-import__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  word-break: break-all;
}

.room-type-import__hint code,
.room-type-import__hint :deep(code) {
  font-family: ui-monospace, monospace;
}

.room-type-import__file {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.room-type-import__file-name {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.room-type-import__alert {
  margin: 0;
}

.room-type-import__preview {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-container);
}

.room-type-import__summary {
  font-size: var(--font-size-body-sm);
}

.room-type-import__errors-title {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
  margin-bottom: var(--space-2);
}

.room-type-import__ok {
  font-size: var(--font-size-body-sm);
  color: var(--color-status-available);
}
</style>
