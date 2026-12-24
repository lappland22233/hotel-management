/*
 * 测试文件：apps/api/test/csv.test.ts
 * 测试目标：验证 CSV 导出工具的两类安全/兼容语义——
 *   - 公式注入防护：单元格以 = + - @、制表符或回车开头时加前导单引号；
 *   - RFC 4180 转义保持不变：逗号 / 双引号 / 换行的引号包裹与引号翻倍、首尾空白加引号、
 *     BOM 与 CRLF 行分隔。
 */
// 严格断言
import assert from 'node:assert/strict'
// 测试钩子与用例
import { describe, test } from 'node:test'

// 被测 CSV 工具（纯函数模块，不依赖运行时配置，可静态导入）
import {
  CSV_BOM,
  centsToYuan,
  csvCell,
  csvLine,
  parseCsv,
  restoreCsvFormulaPrefix,
  toCsvText,
} from '../src/lib/csv.ts'

/** CSV 单元格转义与公式注入防护。 */
describe('CSV 导出转义与公式注入防护', () => {
  test('以 = + - @ 制表符或回车开头的单元格加前导单引号', () => {
    // 公式起始字符逐个覆盖
    assert.equal(csvCell('=1+1'), "'=1+1")
    assert.equal(csvCell('+SUM(A1:A2)'), "'+SUM(A1:A2)")
    assert.equal(csvCell('-2+3'), "'-2+3")
    assert.equal(csvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)")
    // 制表符开头：加单引号；制表符本身不触发引号包裹（RFC 4180 只要求逗号/引号/换行加引号）
    assert.equal(csvCell('\t=cmd'), "'\t=cmd")
    // 回车开头：加单引号后仍按原规则用双引号包裹（CR 会破坏行结构）
    assert.equal(csvCell('\r=cmd'), "\"'\r=cmd\"")
    // 数字也按字符串规则处理：负数同样被视作 '-' 开头
    assert.equal(csvCell(-12), "'-12")
  })

  test('公式开头且含逗号/引号/换行时叠加 RFC 4180 转义', () => {
    // 含逗号：加单引号后再用双引号包裹
    assert.equal(csvCell('=1,2'), "\"'=1,2\"")
    // 含双引号：加单引号、包裹双引号并把内部引号翻倍
    assert.equal(csvCell('=HYPERLINK("http://example.test","x")'), "\"'=HYPERLINK(\"\"http://example.test\"\",\"\"x\"\")\"")
    // 含换行：加单引号后整体包裹，换行保留在引号内
    assert.equal(csvCell('+A1\n+B1'), "\"'+A1\n+B1\"")
  })

  test('普通单元格的 RFC 4180 转义保持不变', () => {
    // 普通文本原样输出
    assert.equal(csvCell('标准房'), '标准房')
    assert.equal(csvCell('2026-12-24'), '2026-12-24')
    assert.equal(csvCell(''), '')
    // 含逗号、双引号、换行：双引号包裹并翻倍内部引号
    assert.equal(csvCell('a,b'), '"a,b"')
    assert.equal(csvCell('a"b'), '"a""b"')
    assert.equal(csvCell('a\nb'), '"a\nb"')
    assert.equal(csvCell('a\r\nb'), '"a\r\nb"')
    // 首尾空白：加引号防止解析器 trim 导致往返不一致
    assert.equal(csvCell(' 前后空格 '), '" 前后空格 "')
    // 数字金额：centsToYuan 产出的两位小数不受公式前缀影响
    assert.equal(csvCell(centsToYuan(156_000)), '1560.00')
  })

  test('整行/整表输出：BOM、CRLF 与公式前缀同时生效', () => {
    // 行内逗号拼接，各单元格独立转义
    assert.equal(
      csvLine(['名称', '=SUM(A1:A2)', 'a,b']),
      "名称,'=SUM(A1:A2),\"a,b\"",
    )
    // 完整 CSV：BOM 在最前、行间与结尾均为 CRLF
    const csv = toCsvText([
      ['名称', '备注'],
      ['=1+1', '正常'],
    ])
    assert.equal(csv, `${CSV_BOM}名称,备注\r\n'=1+1,正常\r\n`)
    // 解析回来时前缀单引号作为文本保留，列数与内容不因防护而错位
    assert.deepEqual(parseCsv(csv), [
      ['名称', '备注'],
      ["'=1+1", '正常'],
    ])
  })

  test('导入还原公式前缀，后面不是触发字符的单引号保持不动', () => {
    assert.equal(restoreCsvFormulaPrefix("'- 含早餐"), '- 含早餐')
    assert.equal(restoreCsvFormulaPrefix("'=1+1"), '=1+1')
    assert.equal(restoreCsvFormulaPrefix("'+SUM(A1)"), '+SUM(A1)')
    assert.equal(restoreCsvFormulaPrefix("'@cmd"), '@cmd')
    assert.equal(restoreCsvFormulaPrefix("'普通描述"), "'普通描述")
    assert.equal(restoreCsvFormulaPrefix('- 含早餐'), '- 含早餐')
  })
})
