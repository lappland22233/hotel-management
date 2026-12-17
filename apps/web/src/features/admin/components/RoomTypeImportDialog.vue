<script setup lang="ts">
/*
 * 组件职责：房型 CSV 批量导入弹窗。
 * - 入参：visible 控制显隐（父级管理）。
 * - 出参：close 请求关闭；imported 携带导入结果，父级据此刷新房型列表。
 * - 流程：选择文件或粘贴文本 → 本地结构预检（空内容 / 行数上限 / 必需表头）
 *   → 服务端 dryRun 预览（新建 / 更新 / 跳过 + 逐行错误）→ 确认后正式写入。
 * - 原则：前端只校验结构，字段合法性一律以服务端为准；失败时保留内容便于修改重试。
 */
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
// 引入 ref 保存局部状态、watch 监听弹窗与文本变化
import { ref, watch } from 'vue'
// 引入 Element Plus 的提示、输入、表格等组件
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElTable,
  ElTableColumn,
} from 'element-plus'

// 引入 CSV 工具：行数上限、表头解析、缺失列判断与基础结构校验
import {
  CSV_MAX_IMPORT_ROWS,
  csvHeaderColumns,
  missingCsvColumns,
  validateCsvImport,
} from '@/shared/csv'
// 统一的提交失败描述工具，提取可读的错误信息
import { describeSubmitFailure } from '@/shared/form-errors'
// 房型导入接口：第二个参数为 dryRun，true 表示只校验不写入
import { importRoomTypes } from '../api/admin-api'
// 导入结果类型：包含新建 / 更新 / 跳过数量与逐行错误
import type { ImportResult } from '../api/types'

// 组件属性：仅需父级传入显隐状态
const props = defineProps<{
  visible: boolean
}>()

// 组件事件：close 请求关闭，imported 携带结果通知父级刷新列表
const emit = defineEmits<{
  // 用户取消时触发，父级隐藏弹窗
  (event: 'close'): void
  // 导入成功后触发，参数为服务端返回的统计结果
  (event: 'imported', result: ImportResult): void
}>()

/**
 * 导入前必须存在的表头列。
 * 只校验「结构」：这些字段是新建房型的必填项，缺列则必然整表失败，提前提示更省事。
 */
// 必需表头常量：缺列时无需请求服务端即可给出明确提示
const REQUIRED_COLUMNS = ['name', 'bedType', 'capacity', 'currency', 'nightlyRateCents']

// 隐藏文件输入框的引用，用于重置选中值以便重复选择同一文件
const fileInput = ref<HTMLInputElement | null>(null)
// 已选文件名，用于界面提示
const fileName = ref('')
// CSV 文本内容：可直接粘贴，也可由文件读取填入
const text = ref('')
// 文件读取中标记：控制输入禁用与「正在读取」提示
const reading = ref(false)
// 本地结构预检错误：例如扩展名不对、缺少表头
const precheckError = ref<string | null>(null)
// 服务端返回的整体错误：例如校验失败或导入失败
const errorMessage = ref<string | null>(null)

/** 服务端 dryRun 的预览结果；为 null 表示尚未校验 */
// 预览结果：非空时展示统计与逐行错误
const preview = ref<ImportResult | null>(null)
// 预览请求中标记：驱动「校验预览」按钮 loading
const previewing = ref(false)
// 导入请求中标记：驱动「确认导入」按钮 loading
const importing = ref(false)

/** 弹窗每次打开都从干净状态开始，避免带入上一次的预览 */
// 监听可见性：每次打开时清空所有状态，保证不会误用上一次的预览结果
watch(
  // 监听源：弹窗可见性
  () => props.visible,
  // 回调：仅处理「打开」这一时机
  (visible) => {
    // 关闭时不做处理，避免无意义重置
    if (!visible) {
      return
    }
    // 清空已选文件名
    fileName.value = ''
    // 清空文本内容
    text.value = ''
    // 清空预检错误
    precheckError.value = null
    // 清空整体错误
    errorMessage.value = null
    // 清空预览结果
    preview.value = null
    // 清空原生输入框的值，否则再次选择同一文件不会触发 change
    if (fileInput.value) {
      fileInput.value.value = ''
    }
  },
)

/** 内容变化后旧的预览结果失效，必须重新校验 */
// 监听文本内容：内容一变就丢弃旧预览与错误，防止「预览是旧数据的」误导用户
watch(text, () => {
  // 丢弃过期预览
  preview.value = null
  // 丢弃过期预检错误
  precheckError.value = null
  // 丢弃过期整体错误
  errorMessage.value = null
})

/** 读取本地文件；编码固定 UTF-8，与导出文件一致 */
// 文件选择回调：校验扩展名后以 UTF-8 读取文本，失败给出可操作提示
function handleFileChange(event: Event): void {
  // 从事件目标取原生 input，再取第一个文件
  const input = event.target as HTMLInputElement | null
  // 取用户选中的文件；未选择时返回
  const file = input?.files?.[0]
  // 没有文件说明用户取消了选择，直接返回
  if (!file) {
    return
  }
  // 扩展名必须为 .csv（忽略大小写），避免误选表格或其他格式
  if (!/\.csv$/i.test(file.name)) {
    // 给出明确提示
    precheckError.value = '请选择扩展名为 .csv 的文件'
    // 清空文件名，避免界面显示误导
    fileName.value = ''
    return
  }

  // 进入读取态，禁用重复选择
  reading.value = true
  // 开始读取前清除旧的预检错误
  precheckError.value = null
  // 用 FileReader 读取文本，避免把文件传到服务端再解析
  const reader = new FileReader()
  // 读取完成：把文本写入 text，界面随即展示在文本域中
  reader.onload = () => {
    // result 可能是字符串或 ArrayBuffer，这里统一转成字符串
    text.value = typeof reader.result === 'string' ? reader.result : String(reader.result ?? '')
    // 记录文件名用于提示
    fileName.value = file.name
    // 退出读取态
    reading.value = false
  }
  // 读取失败：提示用户重试或改为粘贴
  reader.onerror = () => {
    precheckError.value = '文件读取失败，请重试或直接粘贴 CSV 内容'
    // 文件名无意义，清空
    fileName.value = ''
    // 退出读取态
    reading.value = false
  }
  // 以 UTF-8 读取，保证与导出文件编码一致，避免中文乱码
  reader.readAsText(file, 'utf-8')
}

/** 本地结构性预检：返回可读提示，通过时返回 null */
// 预检：先做基础结构校验，再检查必需表头列，返回错误文案或 null
function precheck(content: string): string | null {
  // 基础校验：空内容、行数上限等通用规则
  const basic = validateCsvImport(content)
  // 基础校验不通过则直接返回其提示
  if (basic) {
    return basic
  }
  // 解析表头并与必需列比对，得到缺失列名
  const missing = missingCsvColumns(csvHeaderColumns(content), REQUIRED_COLUMNS)
  // 存在缺失列时拼出具体列名，便于用户一次补齐
  if (missing.length > 0) {
    return `CSV 缺少必需的表头列：${missing.join('、')}`
  }
  // 全部通过
  return null
}

/** 校验预览：调用服务端 dryRun，只校验不写入 */
// 执行预览：先本地预检，再带 dryRun=true 请求服务端，结果只展示不落库
async function runDryRun(): Promise<void> {
  // 预览或导入进行中则忽略，避免并发请求
  if (previewing.value || importing.value) {
    return
  }
  // 取当前文本快照，避免请求过程中文本变化导致结果与内容不一致
  const content = text.value
  // 先做本地结构预检，能在前端拦下的错误不浪费一次请求
  const localError = precheck(content)
  // 预检失败：展示错误并清空预览
  if (localError) {
    precheckError.value = localError
    preview.value = null
    return
  }

  // 预检通过，清除旧的预检错误
  precheckError.value = null
  // 清除旧的整体错误
  errorMessage.value = null
  // 进入预览态
  previewing.value = true
  // try/finally 保证预览态复位
  try {
    // dryRun=true：服务端逐行校验并返回统计与错误，但不写入
    preview.value = await importRoomTypes(content, true)
  } catch (error) {
    // 失败时清空预览，避免展示过期结果
    preview.value = null
    // 展示可读错误；取不到时给兜底文案
    errorMessage.value = describeSubmitFailure(error).message || '校验失败，请稍后重试'
  } finally {
    // 退出预览态
    previewing.value = false
  }
}

/** 确认导入：按同一内容正式写入，成功后通知父级刷新 */
// 正式导入：dryRun=false 调用同一接口，成功后提示统计并通知父级
async function confirmImport(): Promise<void> {
  // 必须有预览结果才允许导入，防止跳过校验直接写入
  if (importing.value || previewing.value || !preview.value) {
    return
  }
  // 进入导入态
  importing.value = true
  // 清除旧错误
  errorMessage.value = null
  // try/finally 保证导入态复位
  try {
    // 正式导入：dryRun=false 表示真实写入
    const result = await importRoomTypes(text.value, false)
    // 用统计数字给出明确结果，便于管理员核对
    ElMessage.success(
      `导入完成：新建 ${result.created} 个、更新 ${result.updated} 个、跳过 ${result.skipped} 行`,
    )
    // 通知父级刷新房型列表
    emit('imported', result)
  } catch (error) {
    // 失败保留内容与预览，用户改完可直接重试
    errorMessage.value = describeSubmitFailure(error).message || '导入失败，请稍后重试'
  } finally {
    // 退出导入态
    importing.value = false
  }
}

// 关闭弹窗：导入过程中禁止关闭，避免写入请求被中断
function close(): void {
  // 导入中忽略关闭请求
  if (importing.value) {
    return
  }
  // 通知父级隐藏弹窗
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
    <!-- 内容容器：纵向堆叠各区块，统一间距 -->
    <div class="room-type-import">
      <!-- 格式说明：列出固定列顺序、多值分隔符、id 留空语义与行数上限 -->
      <p class="room-type-import__hint">
        列固定为
        <!-- 列名与顺序说明：用等宽字体完整列出后端约定的 10 个字段，用户可直接照抄表头，避免因顺序或拼写不符整表失败 -->
        <code
          >id,name,bedType,capacity,currency,nightlyRateCents,enabled,description,amenities,imageUrls</code
        >； <code>amenities</code>、<code>imageUrls</code> 用 <code>|</code> 分隔，<code>id</code>
        留空表示新建。单次最多 {{ CSV_MAX_IMPORT_ROWS }} 行。
      </p>

      <!-- 文件选择：用 label 包裹原生 input，点击文字即可选择文件 -->
      <label class="room-type-import__file">
        <!-- 文件选择按钮的可见文案 -->
        <span class="room-type-import__file-label">选择本地 CSV 文件（UTF-8）</span>
        <!-- 原生文件输入：限定 csv 类型；读取或导入中禁用，change 时读取内容 -->
        <input
          ref="fileInput"
          class="room-type-import__file-input"
          type="file"
          accept=".csv,text/csv"
          :disabled="reading || importing"
          @change="handleFileChange"
        />
      </label>
      <!-- 已选文件名提示：仅在选中文件后显示，便于确认读的是哪个文件 -->
      <p v-if="fileName" class="room-type-import__file-name">已选择：{{ fileName }}</p>
      <!-- 读取中提示：role=status 让读屏在状态变化时播报 -->
      <p v-if="reading" class="room-type-import__file-name" role="status">正在读取文件…</p>

      <!-- 文本域：CSV 内容的唯一来源，既可粘贴也可由文件读取自动填入；导入中禁用避免内容变化 -->
      <ElInput
        v-model="text"
        type="textarea"
        :rows="10"
        resize="vertical"
        placeholder="在此粘贴 CSV 内容，或选择本地文件后自动填入"
        :disabled="importing"
        aria-label="房型 CSV 内容"
      />

      <!-- 预检警告：本地结构校验失败时展示，不可手动关闭 -->
      <ElAlert
        v-if="precheckError"
        class="room-type-import__alert"
        type="warning"
        :closable="false"
        show-icon
        :title="precheckError"
      />

      <!-- 整体错误：服务端校验或导入失败时展示，不可手动关闭 -->
      <ElAlert
        v-if="errorMessage"
        class="room-type-import__alert"
        type="error"
        :closable="false"
        show-icon
        :title="errorMessage"
      />

      <!-- 预览区块：仅在拿到 dryRun 结果后渲染 -->
      <div v-if="preview" class="room-type-import__preview">
        <!-- 统计摘要：明确标注「未写入」，避免用户以为已完成导入 -->
        <p class="room-type-import__summary">
          校验结果（未写入）：新建 <strong>{{ preview.created }}</strong> 个、更新
          <!-- 更新数量：由服务端按 id 命中已有房型并判定内容有变化的行数，配合「未写入」提醒这只是预览结果 -->
          <strong>{{ preview.updated }}</strong> 个、跳过 <strong>{{ preview.skipped }}</strong> 行
        </p>

        <!-- 逐行错误：有错误时用表格展示行号与原因，方便定位到具体行 -->
        <div v-if="preview.errors.length > 0" class="room-type-import__errors">
          <!-- 错误表格标题 -->
          <p class="room-type-import__errors-title">逐行错误</p>
          <!-- 错误表格：数据为错误列表，小尺寸带边框，以行号为行键 -->
          <ElTable :data="preview.errors" size="small" row-key="line" border>
            <!-- 行号列：定位到 CSV 中的第几行 -->
            <ElTableColumn prop="line" label="行号" width="90" />
            <!-- 原因列：展示服务端给出的具体校验错误 -->
            <ElTableColumn prop="message" label="原因" />
          </ElTable>
        </div>
        <!-- 全部通过提示：与上方逐行错误互斥展示，用通过色给出「可以放心点确认导入」的正向反馈 -->
        <p v-else class="room-type-import__ok">全部数据行都通过了校验</p>
      </div>
    </div>

    <!-- 底部按钮插槽：取消、校验预览、确认导入 -->
    <template #footer>
      <!-- 取消按钮：导入中禁用，点击走统一关闭流程 -->
      <ElButton :disabled="importing" @click="close">取消</ElButton>
      <!-- 校验预览按钮：预览中显示 loading；文本为空或正在读取时禁用 -->
      <ElButton
        :loading="previewing"
        :disabled="importing || reading || !text.trim()"
        @click="runDryRun"
      >
        校验预览
      </ElButton>
      <!-- 确认导入按钮：主按钮；必须先有预览结果，且预览中、读取中或导入中均禁用 -->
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
/* 内容容器：纵向排列，各区块之间留出统一间距 */
.room-type-import {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* 格式说明：弱化颜色，允许长列名换行断词避免撑破弹窗 */
.room-type-import__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  word-break: break-all;
}

/* 说明中的等宽代码：使用等宽字体，便于逐字核对列名 */
.room-type-import__hint code,
.room-type-import__hint :deep(code) {
  font-family: ui-monospace, monospace;
}

/* 文件选择区域：纵向排列说明与输入，弱化颜色 */
.room-type-import__file {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

/* 文件名与读取状态文字：次要信息，使用弱化色 */
.room-type-import__file-name {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

/* 提示条：去掉 ElAlert 默认外边距，避免与容器间距叠加 */
.room-type-import__alert {
  margin: 0;
}

/* 预览区块：纵向排列，加边框与内边距，与编辑区视觉分隔 */
.room-type-import__preview {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-container);
}

/* 统计摘要：与说明文字同字号，数字用 strong 强调 */
.room-type-import__summary {
  font-size: var(--font-size-body-sm);
}

/* 错误区标题：弱化色小字，与表格拉开间距 */
.room-type-import__errors-title {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
  margin-bottom: var(--space-2);
}

/* 全部通过提示：使用可用态绿色，表达正向结果 */
.room-type-import__ok {
  font-size: var(--font-size-body-sm);
  color: var(--color-status-available);
}
</style>
