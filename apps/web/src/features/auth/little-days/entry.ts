/** 只用于切换本地视图，不能作为员工凭据或会话。 */
export function opensLittleDays(username: string, password: string): boolean {
  return username === '0d00' && password === '0721'
}
