// @vitest-environment jsdom
// Settings > Paid steps and service tiers: the default tier control (it was "Processing option" under AI Provider), and the AI Provider's model select.
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AIServiceTierSelector from '../../src/components/ai/AIServiceTierSelector.jsx'
import AIModelSelector from '../../src/components/ai/AIModelSelector.jsx'
import { formFromSelection, selectionFromForm } from '../../src/modules/ai/aiSettings.js'
import { formFromSettings, settingsFromForm } from '../../src/modules/ai/gateClient.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root
let container
afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  vi.unstubAllGlobals()
})

async function render(element) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(element) })
}

describe('default service tier control', () => {
  it('offers Standard and Flex, defaults to Standard, and does not contradict the job-ops re-ask', async () => {
    await render(createElement(AIServiceTierSelector, { value: undefined, onChange() {} }))
    const select = container.querySelector('select')
    expect(select.value).toBe('standard')
    expect([...select.options].map((o) => o.textContent)).toEqual(['Standard', 'Flex (about half the price)'])
    expect(container.textContent).not.toMatch(/never silently replaced/i)
    expect(container.textContent).toMatch(/job-ops fit/i) // the one exception to "flex is not retried at Standard" is named
    expect(container.textContent).not.toMatch(/service_tier|sk-/i)
  })

  it('reports Flex when chosen', async () => {
    const changes = []
    await render(createElement(AIServiceTierSelector, { value: 'standard', onChange: (v) => changes.push(v) }))
    const select = container.querySelector('select')
    await act(async () => {
      select.value = 'flex'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(changes).toEqual(['flex'])
  })

  it('the provider save leaves the default tier alone (it has its own save), and the form still round-trips it', () => {
    const form = formFromSelection({ provider: 'openai', model: 'm', serviceTier: 'flex' })
    expect(selectionFromForm(form).serviceTier).toBe('flex')
    expect(Object.hasOwn(selectionFromForm(form, { withTier: false }), 'serviceTier')).toBe(false)
    expect(selectionFromForm({ ...formFromSelection(null), serviceTier: 'fast' }).serviceTier).toBe('standard')
  })
})

describe('step service tiers', () => {
  it('reading, role classification and engine fill each keep their own tier; empty removes it', () => {
    const form = formFromSettings({ featureServiceTiers: { enrichment: 'flex', 'fit3-classify': 'standard' }, claudeCodeSubscription: {} })
    expect([form.readingServiceTier, form.classificationServiceTier, form.engineServiceTier]).toEqual(['flex', 'standard', ''])
    const sent = settingsFromForm({ ...form, engineServiceTier: 'flex', readingServiceTier: '', subscriptionFeatures: ['jobAnalysis'] }).featureServiceTiers
    expect(sent).toEqual({ enrichment: null, 'fit3-classify': 'standard', 'evidence-matcher': 'flex', qualification: null })
  })
})

describe('model select', () => {
  it('always has the model the server holds as an option, even when the provider list does not name it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ models: ['gpt-other'] }) })))
    await render(createElement(AIModelSelector, { settings: { provider: 'openai', model: 'gpt-6-luna', baseUrl: '' }, onChange() {} }))
    const select = container.querySelector('select')
    expect(select.value).toBe('gpt-6-luna')
    expect([...select.options].map((o) => o.value)).toContain('gpt-6-luna')
  })
})
