import { expect, test } from '@playwright/test'
import { attachScreenshot, expectNoPageOverflow, settle } from './helpers'

const PUBLIC_ROUTES = [
  { path: '/', title: '门户首页', content: /查看可订房型|查找空房|房型/ },
  { path: '/rooms', title: '房型列表', content: /房型/ },
  { path: '/rooms/deluxe-king', title: '房型详情', content: /高级大床房/ },
  { path: '/login', title: '员工登录', content: /员工登录/ },
  { path: '/register', title: '注册页', content: /注册员工账号/ },
  { path: '/forgot-password', title: '找回密码', content: /找回密码/ },
  { path: '/reset-password', title: '重置密码', content: /重置密码/ },
  { path: '/this-route-does-not-exist', title: '404', content: /页面不存在/ },
] as const

for (const width of [1280, 768, 360]) {
  test(`公共与认证页在 ${width}px 下主题一致、标题唯一且不横向溢出`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 360 ? 780 : 900 })
    for (const route of PUBLIC_ROUTES) {
      await page.goto(route.path)
      await expect(page.locator('html')).toHaveAttribute('data-surface', 'public')
      await settle(page)
      await expect(page.locator('h1')).toHaveCount(1)
      await expect(page.locator('h1')).toContainText(
        route.title === '门户首页' ? /.+/ : route.content,
      )
      await expectNoPageOverflow(page, `${route.path} @${width}`)
      await expect(page.locator('body')).not.toContainText('酒馆')
      if (width === 1280) {
        await attachScreenshot(page, testInfo, `${route.title}-${width}`)
      }
    }
  })
}

test('403 使用后台主题；站内登录入口使用 SPA 路由不整页刷新', async ({ page }) => {
  await page.goto('/403')
  await expect(page.locator('html')).toHaveAttribute('data-surface', 'admin')
  await expect(page.locator('h1')).toHaveCount(1)

  await page.goto('/')
  await settle(page)
  await page.evaluate(() => {
    ;(window as unknown as { __spaMarker: boolean }).__spaMarker = true
  })
  await page.getByRole('link', { name: '员工登录' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.locator('h1')).toHaveText('员工登录')
  const marker = await page.evaluate(
    () => (window as unknown as { __spaMarker?: boolean }).__spaMarker === true,
  )
  expect(marker).toBe(true)
})
