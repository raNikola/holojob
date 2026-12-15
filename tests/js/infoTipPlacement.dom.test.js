// @vitest-environment jsdom
// The shared info tooltip (owner brief 2026-12-15) never opens cut off by the screen: it flips left when there is no room on the right, and up or down when the top or
// the bottom would cut it. jsdom has no layout, so the rectangles are supplied.
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { tipPlacement } from '../../src/modules/ui/tipPlacement.js'
import InfoTip from '../../src/components/ui/InfoTip.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const rect = (left, top, width = 14, height = 14) => ({ left, top, right: left + width, bottom: top + height, width, height })
const VIEW = { width: 1000, height: 700 }
const TIP = { width: 256, height: 80 }

describe('tipPlacement', () => {
  it('keeps the preferred side when it fits', () => {
    expect(tipPlacement(rect(100, 300), TIP, VIEW)).toEqual({ x: 'left', y: 'up' })
    expect(tipPlacement(rect(600, 300), TIP, VIEW, 'right')).toEqual({ x: 'right', y: 'up' })
  })
  it('opens to the left when there is no room on the right, and to the right when a right-aligned tip has none on the left', () => {
    expect(tipPlacement(rect(900, 300), TIP, VIEW).x).toBe('right')
    expect(tipPlacement(rect(20, 300), TIP, VIEW, 'right').x).toBe('left')
  })
  it('flips below when there is no room above, stays above when there is no room below', () => {
    expect(tipPlacement(rect(100, 20), TIP, VIEW).y).toBe('down')
    expect(tipPlacement(rect(100, 680), TIP, VIEW).y).toBe('up')
  })
  it('when neither side fits it takes the roomier one and never throws', () => {
    expect(tipPlacement(rect(5, 5), { width: 900, height: 900 }, VIEW)).toEqual({ x: 'left', y: 'down' })
  })
})

describe('InfoTip at the edge of the screen', () => {
  let root
  let host
  afterEach(() => { act(() => root?.unmount()); host?.remove() })
  function open(anchor, box) {
    const original = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function rectOf() { return this.getAttribute('role') === 'tooltip' ? box : this.classList.contains('relative') ? anchor : original.call(this) }
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => root.render(createElement(InfoTip, { text: 'Some help', label: 'About Contract' })))
    act(() => { host.querySelector('button').dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    Element.prototype.getBoundingClientRect = original
    return host.querySelector('[role="tooltip"]')
  }
  it('opens to the left of an icon at the right edge, above it', () => {
    const tip = open(rect(window.innerWidth - 30, 300), rect(0, 0, 256, 60))
    expect(tip.className).toContain('right-0')
    expect(tip.className).toContain('bottom-full')
  })
  it('opens below an icon at the top edge, and as before in the middle of the screen', () => {
    expect(open(rect(100, 4), rect(0, 0, 256, 60)).className).toContain('top-full')
    act(() => root.unmount())
    host.remove()
    const middle = open(rect(100, 300), rect(0, 0, 256, 60))
    expect(middle.className).toContain('left-0')
    expect(middle.className).toContain('bottom-full')
  })
})
