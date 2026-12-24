import { expect, type Page, type TestInfo } from '@playwright/test'

export const OPS = { username: 'ops', password: 'OpsAdmin@2026' }
export const HOUSEKEEPING = { username: 'housekeeping', password: 'HouseKeeping@2026' }
export const ATTENDANT = { username: 'attendant', password: 'Attendant@2026' }

export async function loginAs(
  page: Page,
  account: { username: string; password: string },
): Promise<void> {
  await page.goto('/login')
  await expect(page.locator('html')).toHaveAttribute('data-surface', 'public')
  await page.getByPlaceholder('请输入员工账号').fill(account.username)
  await page.getByPlaceholder('请输入密码').fill(account.password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/admin(?:\/|\?|$)/)
  await expect(page.locator('h1')).toHaveCount(1)
}

export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle')
  await expect(page.locator('.loading-state')).toHaveCount(0)
}

export async function expectNoPageOverflow(page: Page, label: string): Promise<void> {
  const sizes = await page.evaluate(() => {
    const clientWidth = document.documentElement.clientWidth
    const offenders: string[] = []
    for (const element of document.querySelectorAll('body *')) {
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      if (
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== 'hidden' &&
        style.position !== 'fixed' &&
        (rect.right > clientWidth + 1 || rect.left < -1)
      ) {
        const id = element.id ? `#${element.id}` : ''
        const classes = [...element.classList]
          .slice(0, 3)
          .map((name) => `.${name}`)
          .join('')
        const scope = element.closest(
          '.filter-field, .filter-bar, .admin-layout__topbar-right, .dialog, .el-dialog, .data-table-card',
        )
        const scopeText = scope
          ? ` in ${[...scope.classList]
              .slice(0, 3)
              .map((name) => `.${name}`)
              .join('')}`
          : ''
        offenders.push(
          `${element.tagName.toLowerCase()}${id}${classes}${scopeText}[${Math.round(rect.left)}→${Math.round(rect.right)}]`,
        )
      }
    }
    return {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth,
      offenders: offenders.slice(0, 10),
    }
  })
  expect(
    sizes.scrollWidth,
    `${label}: 页面级横向滚动 ${sizes.scrollWidth} > ${sizes.clientWidth}：${sizes.offenders.join('; ')}`,
  ).toBeLessThanOrEqual(sizes.clientWidth + 1)
}

export async function attachScreenshot(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  const image = await page.screenshot({ fullPage: true })
  await testInfo.attach(name, { body: image, contentType: 'image/png' })
}
