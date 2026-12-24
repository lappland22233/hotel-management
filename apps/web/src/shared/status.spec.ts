import { describe, expect, it } from 'vitest'
import {
  availabilityBadge,
  cleaningStatusBadge,
  enabledBadge,
  maintenanceBadge,
  reservationStatusBadge,
  roomStatusBadge,
} from './status'

describe('业务状态登记表', () => {
  it('房态与预订、清洁、可售性使用统一文案和 tone', () => {
    expect(roomStatusBadge('available')).toEqual({ label: '可用', tone: 'positive' })
    expect(roomStatusBadge('reserved')).toEqual({ label: '已预订', tone: 'info' })
    expect(roomStatusBadge('occupied')).toEqual({ label: '入住中', tone: 'active' })
    expect(roomStatusBadge('needs_cleaning')).toEqual({ label: '待清洁', tone: 'attention' })
    expect(roomStatusBadge('maintenance')).toEqual({ label: '维修中', tone: 'critical' })

    expect(reservationStatusBadge('reserved')).toEqual({ label: '已预订', tone: 'info' })
    expect(reservationStatusBadge('checked_in')).toEqual({ label: '入住中', tone: 'active' })
    expect(reservationStatusBadge('checked_out')).toEqual({ label: '已退房', tone: 'neutral' })
    expect(reservationStatusBadge('cancelled')).toEqual({ label: '已取消', tone: 'neutral' })

    expect(cleaningStatusBadge('clean')).toEqual({ label: '已清洁', tone: 'positive' })
    expect(cleaningStatusBadge('needs_cleaning')).toEqual({ label: '待清洁', tone: 'attention' })
  })

  it('入住中/已预订在房态与预订之间保持同一 tone', () => {
    expect(reservationStatusBadge('checked_in').tone).toBe(roomStatusBadge('occupied').tone)
    expect(reservationStatusBadge('reserved').tone).toBe(roomStatusBadge('reserved').tone)
  })

  it('可售性不叫房态，不使用维修红', () => {
    expect(availabilityBadge(true)).toEqual({ label: '可售', tone: 'positive' })
    expect(availabilityBadge(false)).toEqual({ label: '已售罄', tone: 'neutral' })
    expect(availabilityBadge(null)).toEqual({ label: '待确认', tone: 'neutral' })
  })

  it('启用与维修状态 tone 明确', () => {
    expect(enabledBadge(true)).toEqual({ label: '已启用', tone: 'positive' })
    expect(enabledBadge(false)).toEqual({ label: '已停用', tone: 'neutral' })
    expect(maintenanceBadge(true)).toEqual({ label: '维修中', tone: 'critical' })
    expect(maintenanceBadge(false)).toEqual({ label: '正常', tone: 'positive' })
  })
})
