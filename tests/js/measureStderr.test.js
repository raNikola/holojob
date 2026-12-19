// A crash in a measurement child keeps its report without values of the data (owner brief 2026-12-19).
import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { failedChild } from '../../scripts/measure-stderr.js'

const crash = (code) => failedChild(spawnSync(process.execPath, ['-e', code], { encoding: 'utf-8', env: { ...process.env, AD: 'SECRET TITLE at https://ad.example/1' } }))

it('keeps the error and its stack, not the data a message or the source line quotes', () => {
  const range = crash("function deep() { throw new RangeError('Invalid string length') } deep()")
  expect(range.failed).toBe('RangeError: Invalid string length')
  expect(range.stderr).toContain('at deep')
  const parsed = crash('JSON.parse(JSON.stringify({ title: process.env.AD }).slice(0, -1) + "x")')
  const quoted = crash('throw new Error(`no ad "${process.env.AD}"`)')
  expect(JSON.stringify([parsed, quoted])).not.toMatch(/SECRET|ad\.example/)
  expect(parsed.failed).toContain('SyntaxError')
})
