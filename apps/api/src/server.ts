import { createApp } from './app.ts'
import { config } from './config.ts'
import { closeDb } from './db/index.ts'
import { runMigrations } from './db/migrate.ts'
import { purgeExpiredSessions } from './http/auth.ts'

/**
 * 启动入口：先确保数据库结构最新并清理过期会话，再监听端口。
 * SIGINT / SIGTERM 时关闭连接，保证 WAL 正常落盘。
 */
function main(): void {
  runMigrations()
  purgeExpiredSessions()

  const app = createApp()
  const server = app.listen(config.port, () => {
    console.log(`酒店管理 API 已启动：http://127.0.0.1:${config.port}/api/v1`)
  })

  const shutdown = (signal: string): void => {
    console.log(`收到 ${signal}，正在关闭服务……`)
    server.close(() => {
      closeDb()
      process.exit(0)
    })
  }

  process.on('SIGINT', () => {
    shutdown('SIGINT')
  })
  process.on('SIGTERM', () => {
    shutdown('SIGTERM')
  })
}

main()
