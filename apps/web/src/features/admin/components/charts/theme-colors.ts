/**
 * 图表与状态标签共用的主题色映射。
 *
 * 颜色一律引用 `styles/theme.css` 中的主题变量（房态五色已定义），
 * 组件里不写死色值，换主题时图表与标签会一起变。
 */
import type { RoomStatus } from '../../api/types'

/** 房态五色：可用绿、已预订蓝、入住中紫、待清洁橙、维修中红 */
export const ROOM_STATUS_COLORS: Record<RoomStatus, string> = {
  available: 'var(--color-status-available)',
  reserved: 'var(--color-status-reserved)',
  occupied: 'var(--color-status-occupied)',
  needs_cleaning: 'var(--color-status-cleaning)',
  maintenance: 'var(--color-status-maintenance)',
}

/**
 * 房态展示顺序。
 * 与 `apps/api/API.md`「房间状态按维修中、入住中、已预订、待清洁、可用优先展示」一致，
 * 因此环形图、图例与表格的顺序保持统一。
 */
export const ROOM_STATUS_ORDER: readonly RoomStatus[] = [
  'maintenance',
  'occupied',
  'reserved',
  'needs_cleaning',
  'available',
]
