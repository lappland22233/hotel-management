/**
 * 图表色映射：使用状态 tone 的 solid token（与徽标共用语义、不同对比度用途）。
 * 颜色原始值在 styles/tokens.css，组件不写死色值。
 */
import type { RoomStatus } from '../../api/types'

/** 房态五色：与共享状态 tone 一一对应 */
export const ROOM_STATUS_COLORS: Record<RoomStatus, string> = {
  available: 'var(--tone-positive-solid)',
  reserved: 'var(--tone-info-solid)',
  occupied: 'var(--tone-active-solid)',
  needs_cleaning: 'var(--tone-attention-solid)',
  maintenance: 'var(--tone-critical-solid)',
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
