import { describe, expect, it } from 'vitest'
import { normalizeNumericText, parseNumericText } from '../src/domain/numbers'

describe('Числовые поля', () => {
  it('сохраняет пустой ввод, убирает ведущие нули и допускает десятичную запятую', () => {
    expect(normalizeNumericText('')).toBe('')
    expect(normalizeNumericText('00012')).toBe('12')
    expect(normalizeNumericText('000')).toBe('0')
    expect(normalizeNumericText('000,25')).toBe('0,25')
    expect(parseNumericText(normalizeNumericText(',25'), 0.01, 1000, 0.01)).toBe(0.25)
  })
  it('проверяет целые границы, точность и недопустимые символы', () => {
    for (const value of ['', '0', '1.5', '41', '1e1', '-1']) expect(parseNumericText(value, 1, 40, 1)).toBeUndefined()
    expect(parseNumericText('40', 1, 40, 1)).toBe(40)
    expect(parseNumericText('8,125', 0, 1000, 0.01)).toBeUndefined()
    expect(parseNumericText('8,25', 0, 1000, 0.01)).toBe(8.25)
  })
})
