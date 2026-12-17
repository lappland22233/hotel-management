/**
 * 图表与状态标签共用的主题色映射。
 *
 * 颜色一律引用 `styles/theme.css` 中的主题变量（房态五色已定义），
 * 组件里不写死色值，换主题时图表与标签会一起变。
 */

/*
 * 模块补充说明（admin/components/charts/theme-colors.ts）：
 * 1. ROOM_STATUS_COLORS 提供「房态 → CSS 变量」映射，供 ECharts 与状态标签共用同一套配色；
 * 2. ROOM_STATUS_ORDER 固定房态的展示顺序，使环形图、图例、表格的排列一致；
 * 3. 使用 CSS 变量而非具体色值，是为了让深浅主题切换、品牌色调整时图表自动跟随。
 */
// 引入房态枚举类型，确保映射表覆盖所有房态且键名受类型约束（漏项会直接编译报错）
import type { RoomStatus } from '../../api/types'

/** 房态五色：可用绿、已预订蓝、入住中紫、待清洁橙、维修中红 */
// Record<RoomStatus, string> 保证五种房态一一对应，新增房态时此处必须补齐
export const ROOM_STATUS_COLORS: Record<RoomStatus, string> = {
  // 可用：绿色，表示可直接售卖
  available: 'var(--color-status-available)',
  // 已预订：蓝色，表示已被订单占用但尚未入住
  reserved: 'var(--color-status-reserved)',
  // 入住中：紫色，表示客人正在住
  occupied: 'var(--color-status-occupied)',
  // 待清洁：橙色，表示需要客房部处理
  needs_cleaning: 'var(--color-status-cleaning)',
  // 维修中：红色，表示暂不可售卖
  maintenance: 'var(--color-status-maintenance)',
}

/**
 * 房态展示顺序。
 * 与 `apps/api/API.md`「房间状态按维修中、入住中、已预订、待清洁、可用优先展示」一致，
 * 因此环形图、图例与表格的顺序保持统一。
 */
// 声明为 readonly 数组：只用于遍历展示顺序，不允许运行时被修改
export const ROOM_STATUS_ORDER: readonly RoomStatus[] = [
  // 维修中最先展示：属于需要优先关注的异常状态
  'maintenance',
  // 其次是入住中：当前在住，业务关注度高
  'occupied',
  // 已预订：即将到店，需要前台提前准备
  'reserved',
  // 待清洁：需要客房部排班处理
  'needs_cleaning',
  // 可用放在最后：数量最多且无需处理
  'available',
]
