import { describe, expect, it } from 'vitest'
import { insertCdk } from '../src/lib/stock'

describe('CDK 库存规则', () => {
  it('临时卡在原列表中点插入两行，末尾追加三行', () => {
    expect(insertCdk('A\nB\nC\nD', 'NEW', 'temporary')).toBe('A\nB\nNEW\nNEW\nC\nD\nNEW\nNEW\nNEW')
  })
  it('奇数列表按 floor(n/2) 定位中点', () => {
    expect(insertCdk('A\nB\nC', 'NEW', 'temporary')).toBe('A\nNEW\nNEW\nB\nC\nNEW\nNEW\nNEW')
  })
  it('空列表仍写入五行同一 CDK', () => {
    expect(insertCdk('', 'NEW', 'temporary')).toBe(Array(5).fill('NEW').join('\n'))
  })
  it('独享卡只在末尾追加一行', () => {
    expect(insertCdk('A\r\nB\r\n', 'NEW', 'exclusive')).toBe('A\nB\nNEW')
  })
  it('保留现有非空行内容与顺序', () => {
    expect(insertCdk(' A \n\n B \n', ' NEW ', 'exclusive')).toBe(' A \n B \nNEW')
  })
  it('存在无凭据的相同卡密时拒绝再次录入', () => {
    expect(() => insertCdk('A\n NEW \nB', 'NEW', 'temporary')).toThrow('已存在')
  })
  it('拒绝空白和多行 CDK', () => {
    expect(() => insertCdk('', ' ', 'temporary')).toThrow()
    expect(() => insertCdk('', 'A\nB', 'exclusive')).toThrow()
  })
})
