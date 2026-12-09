import { Router } from 'express'

import { getAuth, requirePermission } from '../../http/auth.ts'
import { errors } from '../../http/errors.ts'
import { findHotel, listHotels } from '../../db/hotels.ts'

/**
 * 门店列表（只读）。
 * 普通员工只看到所属门店，用于后台展示门店名与币种；
 * ops_admin 看到全部门店，作为 `hotelId` 切换的数据来源。
 */
export const adminHotelsRouter: Router = Router()

adminHotelsRouter.get('/hotels', requirePermission('hotel:view'), (_req, res) => {
  const auth = getAuth(res)
  if (auth.staff.role === 'ops_admin') {
    res.json({ items: listHotels() })
    return
  }
  const own = findHotel(auth.staff.hotelId)
  if (own === undefined) {
    throw errors.notFound('未找到所属门店')
  }
  res.json({ items: [own] })
})
