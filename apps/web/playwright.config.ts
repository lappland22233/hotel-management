import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, devices } from '@playwright/test'

const WEB_DIR = path.dirname(fileURLToPath(import.meta.url))
const API_DIR = path.resolve(WEB_DIR, '../api')
const API_PORT = 3210
const WEB_PORT = 4173
const BASE_URL = `http://127.0.0.1:${WEB_PORT}`
const DATABASE_FILE = path.resolve(API_DIR, 'data/e2e.sqlite')

const inheritedEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  ),
)

const apiEnv = {
  ...inheritedEnv,
  NODE_ENV: 'test',
  PORT: String(API_PORT),
  DATABASE_FILE,
  HOTEL_TIME_ZONE: 'Asia/Shanghai',
  SESSION_TTL_HOURS: '8',
  COOKIE_SECURE: 'false',
  TRUST_PROXY: 'false',
  PASSWORD_RESET_DEV_TOKEN: 'false',
  TRUSTED_ORIGINS: `${BASE_URL},http://localhost:${WEB_PORT}`,
  SEED_MANAGER_USERNAME: 'manager',
  SEED_MANAGER_PASSWORD: 'Manager@2026',
  SEED_MANAGER_NAME: '李经理',
  SEED_FRONT_DESK_USERNAME: 'frontdesk',
  SEED_FRONT_DESK_PASSWORD: 'FrontDesk@2026',
  SEED_FRONT_DESK_NAME: '王前台',
  SEED_HOUSEKEEPING_USERNAME: 'housekeeping',
  SEED_HOUSEKEEPING_PASSWORD: 'HouseKeeping@2026',
  SEED_HOUSEKEEPING_NAME: '张保洁',
  SEED_ATTENDANT_USERNAME: 'attendant',
  SEED_ATTENDANT_PASSWORD: 'Attendant@2026',
  SEED_ATTENDANT_NAME: '刘楼层',
  SEED_OPS_USERNAME: 'ops',
  SEED_OPS_PASSWORD: 'OpsAdmin@2026',
  SEED_OPS_NAME: '运维值班',
}

const webEnv = {
  ...inheritedEnv,
  VITE_PORTAL_DATA_SOURCE: 'mock',
  VITE_API_BASE_URL: '/api/v1',
  VITE_API_PROXY_TARGET: `http://127.0.0.1:${API_PORT}`,
  VITE_HOTEL_TIME_ZONE: 'Asia/Shanghai',
  VITE_HOTEL_ID: 'hotel-main',
  VITE_HOTEL_NAME: '示例酒店',
}

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',
  use: {
    baseURL: BASE_URL,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node --disable-warning=ExperimentalWarning src/db/e2e-fixture.ts && npm run start',
      cwd: API_DIR,
      env: apiEnv,
      url: `http://127.0.0.1:${API_PORT}/api/v1/public/hotels`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `npm run dev -- --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      cwd: WEB_DIR,
      env: webEnv,
      url: BASE_URL,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
})
