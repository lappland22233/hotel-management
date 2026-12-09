import { Router } from 'express'
import { z } from 'zod'

import { parseWith } from '../../http/validation.ts'
import { localDateSchema, paginationSchema, toPagination } from '../shared/schemas.ts'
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
  ...paginationSchema.shape,
})

const detailQuerySchema = z.strictObject(dateFilterShape)

/** 门户公开房型查询，无需登录。 */
export const publicRoomTypesRouter: Router = Router()

publicRoomTypesRouter.get('/room-types', (req, res) => {
  const query = parseWith(listQuerySchema, req.query, '查询条件有误，请检查后重试')
  assertDateFilters(query)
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
    ),
  )
})

publicRoomTypesRouter.get('/room-types/:roomTypeId', (req, res) => {
  const query = parseWith(detailQuerySchema, req.query, '查询条件有误，请检查后重试')
  assertDateFilters(query)
  res.json(
    getPublicRoomType(req.params.roomTypeId, {
      checkinDate: query.checkinDate,
      checkoutDate: query.checkoutDate,
      guestCount: query.guestCount,
    }),
  )
})
