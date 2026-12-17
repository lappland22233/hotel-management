/*
 * 模块职责：API 进程的启动与优雅退出入口（`npm start` 的实际执行文件）。
 *
 * 启动顺序：
 * 1. 执行数据库迁移（把结构升级到最新，老库补列/补数据）；
 * 2. 清理过期会话（避免历史登录凭证在重启后仍占用唯一索引）；
 * 3. 组装 Express 应用并监听端口；
 * 4. 注册 SIGINT / SIGTERM 处理，先停止接收新连接再关闭数据库，保证 WAL 中的
 *    已提交数据完整落盘（否则非正常退出可能留下 -wal 文件与不一致状态）。
 */

// 应用工厂：只组装中间件与路由，不监听端口
import { createApp } from './app.ts'
// 运行配置：监听端口在此读取（已在模块加载时完成校验）
import { config } from './config.ts'
// 关闭 SQLite 连接：优雅退出时调用，确保 WAL 检查点完成
import { closeDb } from './db/index.ts'
// 迁移执行器：启动即把库结构升到最新，避免带着旧表结构提供预订服务
import { runMigrations } from './db/migrate.ts'
// 过期会话清理：登录会话有 TTL，启动时先清一遍历史残留
import { purgeExpiredSessions } from './http/auth.ts'

/**
 * 启动入口：先确保数据库结构最新并清理过期会话，再监听端口。
 * SIGINT / SIGTERM 时关闭连接，保证 WAL 正常落盘。
 */
function main(): void {
  // 同步执行待应用的迁移：失败会直接抛错终止启动，绝不带着半成品结构对外服务
  runMigrations()
  // 清理已经超过 TTL 的会话，避免过期会话继续占用唯一索引并留下可被复用的凭证
  purgeExpiredSessions()

  // 组装应用实例（此时路由与中间件顺序已确定）
  const app = createApp()
  // 开始监听端口；回调在真正绑定成功后触发，用于打印可点击的地址
  const server = app.listen(config.port, () => {
    // 打印带版本前缀的基地址，方便开发时直接拼接接口路径调试
    console.log(`酒店管理 API 已启动：http://127.0.0.1:${config.port}/api/v1`)
  })

  /**
   * 优雅退出：先关闭 HTTP 服务器（停止接收新连接、等待在途请求结束），
   * 再关闭数据库连接，最后以 0 退出。
   * @param signal 触发退出的信号名，仅用于日志区分是 Ctrl+C 还是编排系统下发
   */
  const shutdown = (signal: string): void => {
    // 打一条日志：容器/守护进程日志里能看清是哪种终止方式
    console.log(`收到 ${signal}，正在关闭服务……`)
    // 回调在既有连接全部结束后执行，此时再关库不会打断仍在读写的请求
    server.close(() => {
      // 关闭 SQLite 连接：驱动会把 WAL 内容合并回主库文件，避免脏恢复
      closeDb()
      // 正常退出码：交给编排系统判定为计划内重启，不触发告警
      process.exit(0)
    })
  }

  // Ctrl+C（交互式开发）：走同一套优雅退出流程
  process.on('SIGINT', () => {
    // 复用关闭逻辑，保证不同信号下的收尾行为一致
    shutdown('SIGINT')
  })
  // SIGTERM（docker stop / k8s 滚动更新）：必须优雅收尾，否则可能丢未落盘数据
  process.on('SIGTERM', () => {
    // 同上，交由 shutdown 统一下线并关闭数据库
    shutdown('SIGTERM')
  })
}

// 直接执行本文件时启动服务（被 import 时不自动启动，便于测试复用各零件）
main()
