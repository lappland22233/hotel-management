import { Router } from 'express'
import { z } from 'zod'

import { resolvePublicHotelId } from '../../http/scope.ts'
import { parseWith } from '../../http/validation.ts'
import {
  hotelScopeShape,
  localDateSchema,
  paginationSchema,
  toPagination,
} from '../shared/schemas.ts'
import { assertDateFilters } from '../shared/filters.ts'
import { getPublicRoomType, listPublicRoomTypes } from './room-types.service.ts'

const dateFilterShape = {
  checkinDate: localDateSchema.optional(),
  checkoutDate: localDateSchema.optional(),
  guestCount: z.coerce
    .number()
    .int('入住人数必须为正整数')
    .min(1, '入住人数必须为正整数')
    .optional(),
}

const listQuerySchema = z.strictObject({
  ...dateFilterShape,
  ...hotelScopeShape,
  ...paginationSchema.shape,
})

const detailQuerySchema = z.strictObject({
  ...dateFilterShape,
  ...hotelScopeShape,
})

/**
 * 门户公开房型查询，无需登录。
 * 门店可选：省略时使用首家启用门店，保持既有门户调用不变。
 */
export const publicRoomTypesRouter: Router = Router()

publicRoomTypesRouter.get('/room-types', (req, res) => {
  const query = parseWith(listQuerySchema, req.query, '查询条件有误，请检查后重试')
  assertDateFilters(query)
  const hotelId = resolvePublicHotelId(query.hotelId)
  const { page, pageSize } = toPagination(query)
  res.json(
    listPublicRoomTypes(
      {
        checkinDate: query.checkinDate,
        checkoutDate: query.checkoutDate,
        guestCount: query.guestCount,
      },
      page,
      pageSize,
      hotelId,
    ),
  )
})

publicRoomTypesRouter.get('/room-types/:roomTypeId', (req, res) => {
  const query = parseWith(detailQuerySchema, req.query, '查询条件有误，请检查后重试')
  assertDateFilters(query)
  const hotelId = resolvePublicHotelId(query.hotelId)
  res.json(
    getPublicRoomType(
      req.params.roomTypeId,
      {
        checkinDate: query.checkinDate,
        checkoutDate: query.checkoutDate,
        guestCount: query.guestCount,
      },
      hotelId,
    ),
  )
})
