// @vitest-environment jsdom
// The salary fields of the Jobs filters (owner brief 2026-12-15): a dot is the thousands separator while typing; the value kept and filtered is a plain number.
import { createElement, act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { editAmount, formatAmount, parseAmount, pastedAmount } from '../../src/modules/jobs/salaryFilter.js'
import SalaryAmountInput from '../../src/components/jobs/SalaryAmountInput.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('salary text helpers', () => {
  it('group by dots, digits only, no decimals, empty stays empty, and the stored value is a plain number', () => {
    expect(editAmount('1000000').text).toBe('1.000.000')
    expect(editAmount('123456789').text).toBe('123.456.789')
    expect(editAmount('12a,5').text).toBe('125')
    expect(editAmount('').text).toBe('')
    expect(editAmount('007').text).toBe('7')
    expect(formatAmount(3000)).toBe('3.000')
    expect(parseAmount('1.000.000')).toBe(1000000)
    expect(parseAmount(editAmount('123456789').text)).toBe(123456789)
  })

  it('keeps the caret after the same digit when a separator appears or goes', () => {
    expect(editAmount('1.0000', 6)).toEqual({ text: '10.000', caret: 6 }) // typed a 0 at the end
    expect(editAmount('1.2345', 3)).toEqual({ text: '12.345', caret: 2 }) // two digits stood before the caret, so it stays after them
    expect(editAmount('1234', 1)).toEqual({ text: '1.234', caret: 1 })
  })

  it('a paste keeps the figure: a decimal part is dropped, a thousands group is kept', () => {
    expect(pastedAmount('€ 1,234.56')).toBe('1234')
    expect(pastedAmount('1234.56')).toBe('1234')
    expect(pastedAmount('1.000')).toBe('1000')
    expect(pastedAmount('1,234,567')).toBe('1234567')
    expect(pastedAmount('abc')).toBe('')
  })
})

describe('SalaryAmountInput', () => {
  let root
  let host
  afterEach(() => { act(() => root?.unmount()); host?.remove() })
  function mount() {
    const seen = { value: '' }
    function Harness() {
      const [text, setText] = useState('')
      seen.value = text
      return createElement(SalaryAmountInput, { value: text, onValue: setText, 'aria-label': 'Salary from' })
    }
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => root.render(createElement(Harness)))
    return { input: host.querySelector('input'), seen }
  }
  const type = (input, text, at = text.length) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    act(() => {
      setter.call(input, text)
      input.setSelectionRange(at, at)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('shows 1.000.000 while typing and the number stays plain', () => {
    const { input, seen } = mount()
    type(input, '1000000')
    expect(input.value).toBe('1.000.000')
    expect(parseAmount(seen.value)).toBe(1000000)
    type(input, '1.000.000x')
    expect(input.value).toBe('1.000.000')
  })

  it('a paste puts the digits in without decimals', () => {
    const { input } = mount()
    input.focus()
    const event = new Event('paste', { bubbles: true, cancelable: true })
    event.clipboardData = { getData: () => '123456789.50' }
    act(() => { input.dispatchEvent(event) })
    expect(input.value).toBe('123.456.789')
  })

  it('Backspace next to a separator steps over it, so the next one removes a digit; emptying leaves it empty', () => {
    const { input, seen } = mount()
    type(input, '12345')
    expect(input.value).toBe('12.345')
    input.setSelectionRange(3, 3) // right after the dot
    const down = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
    act(() => { input.dispatchEvent(down) })
    expect(down.defaultPrevented).toBe(true)
    expect(input.selectionStart).toBe(2)
    type(input, '')
    expect(seen.value).toBe('')
    expect(parseAmount(seen.value)).toBeNull()
  })
})
