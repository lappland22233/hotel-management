import { expect, test } from '@playwright/test'
import {
  ATTENDANT,
  HOUSEKEEPING,
  OPS,
  attachScreenshot,
  expectNoPageOverflow,
  loginAs,
  settle,
} from './helpers'

const ADMIN_ROUTES = [
  { path: '/admin', title: '房态看板' },
  { path: '/admin/room-types', title: '房型' },
  { path: '/admin/rooms', title: '房间' },
  { path: '/admin/reservations', title: '预订' },
  { path: '/admin/reservations/new', title: '新建预订' },
  { path: '/admin/stays', title: '入住退房' },
  { path: '/admin/staff', title: '员工' },
  { path: '/admin/hotels', title: '门店与汇率' },
  { path: '/admin/reports', title: '营收报表' },
  { path: '/admin/audit-logs', title: '审计日志' },
] as const

for (const width of [1280, 768, 360]) {
  test(`后台全部路由在 ${width}px 下只有一个 h1 且无页面级横向溢出`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await loginAs(page, OPS)
    for (const route of ADMIN_ROUTES) {
      await page.goto(route.path)
      await expect(page.locator('html')).toHaveAttribute('data-surface', 'admin')
      await settle(page)
      await expect(page.locator('h1')).toHaveCount(1)
      await expect(page.locator('h1')).toHaveText(route.title)
      await expectNoPageOverflow(page, `${route.path} @${width}`)
      if (width === 1280) {
        await attachScreenshot(page, testInfo, `${route.title}-${width}`)
      }
    }
  })
}

test('房态看板展示统一的五种状态文案', async ({ page }) => {
  await loginAs(page, OPS)
  await settle(page)
  const badges = await page.locator('.status-badge__text').allTextContents()
  for (const label of ['可用', '已预订', '入住中', '待清洁', '维修中']) {
    expect(badges, `缺少状态徽标：${label}`).toContain(label)
  }
})

test('后端按角色限制房态筛选，前端隐藏无权字段与图例点击', async ({ page }) => {
  await loginAs(page, HOUSEKEEPING)
  await settle(page)
  await expect(page.locator('.filter-field__label')).toHaveText(['日期', '楼层'])
  await expect(page.locator('.room-status-donut__legend button')).toHaveCount(0)
  await expect(page.locator('.room-status-donut__legend')).toBeVisible()

  await page.context().clearCookies()
  await loginAs(page, ATTENDANT)
  await settle(page)
  await expect(page.locator('.filter-field__label')).toHaveText(['日期', '楼层', '房态'])
  await expect(page.locator('.room-status-donut__legend button').first()).toBeVisible()
})

test('弹窗在 360px 视口内不越界', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await loginAs(page, OPS)
  await page.goto('/admin/rooms')
  await settle(page)
  await page.getByRole('button', { name: '新建房间' }).click()
  const dialog = page.locator('.el-dialog')
  await expect(dialog).toBeVisible()
  const box = await dialog.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(361)
  // 组件样式缺失时弹窗背景透明并贴在视口顶部，这两项用来锁住样式已加载。
  const background = await dialog.evaluate((element) => getComputedStyle(element).backgroundColor)
  expect(background).not.toBe('rgba(0, 0, 0, 0)')
  expect(background).not.toBe('transparent')
  expect(box!.y).toBeGreaterThan(0)
  await expectNoPageOverflow(page, '新建房间弹窗 @360')
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toBeHidden()
})

test('审计页、空态与门店字段使用统一文案', async ({ page }) => {
  await loginAs(page, OPS)
  await page.goto('/admin/audit-logs')
  await settle(page)
  await expect(page.locator('.el-table__body')).toContainText('room_type.update')
  await page.goto('/admin/hotels')
  await settle(page)
  await expect(page.locator('.el-table__body').nth(1)).toContainText('1 CNY 可兑换')
  await expect(page.locator('body')).not.toContainText('409')
})
