/**
 * 业务状态展示登记表：枚举 → 文案 + tone。
 * 文案来自 contracts/domain.ts；tone 决定颜色，与文案始终同时显示。
 */
import {
  CLEANING_STATUS_LABELS,
  RESERVATION_STATUS_LABELS,
  ROOM_STATUS_LABELS,
} from '@contracts/domain'
import type { CleaningStatus, ReservationStatus, RoomStatus } from '@contracts/domain'

export type StatusTone = 'positive' | 'info' | 'active' | 'attention' | 'critical' | 'neutral'

export interface StatusPresentation {
  label: string
  tone: StatusTone
}

const ROOM_STATUS_TONES: Record<RoomStatus, StatusTone> = {
  available: 'positive',
  reserved: 'info',
  occupied: 'active',
  needs_cleaning: 'attention',
  maintenance: 'critical',
}

const RESERVATION_STATUS_TONES: Record<ReservationStatus, StatusTone> = {
  reserved: 'info',
  checked_in: 'active',
  checked_out: 'neutral',
  cancelled: 'neutral',
}

const CLEANING_STATUS_TONES: Record<CleaningStatus, StatusTone> = {
  clean: 'positive',
  needs_cleaning: 'attention',
}

export function roomStatusBadge(status: RoomStatus): StatusPresentation {
  return { label: ROOM_STATUS_LABELS[status], tone: ROOM_STATUS_TONES[status] }
}

export function reservationStatusBadge(status: ReservationStatus): StatusPresentation {
  return { label: RESERVATION_STATUS_LABELS[status], tone: RESERVATION_STATUS_TONES[status] }
}

export function cleaningStatusBadge(status: CleaningStatus): StatusPresentation {
  return { label: CLEANING_STATUS_LABELS[status], tone: CLEANING_STATUS_TONES[status] }
}

/** 房型可售性（不是房态）：true 可售、false 已售罄、null/undefined 待确认 */
export function availabilityBadge(available: boolean | null | undefined): StatusPresentation {
  if (available === true) return { label: '可售', tone: 'positive' }
  if (available === false) return { label: '已售罄', tone: 'neutral' }
  return { label: '待确认', tone: 'neutral' }
}

export function enabledBadge(enabled: boolean): StatusPresentation {
  return enabled ? { label: '已启用', tone: 'positive' } : { label: '已停用', tone: 'neutral' }
}

export function maintenanceBadge(maintenance: boolean): StatusPresentation {
  return maintenance ? { label: '维修中', tone: 'critical' } : { label: '正常', tone: 'positive' }
}
