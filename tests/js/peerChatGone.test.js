import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { NAV_ITEMS, VIEWS } from '../../src/modules/appNavigation.js'

describe('Peer Chat is gone', () => {
  it('has no view, nav item or chat module', () => {
    expect(VIEWS.PEER_CHAT).toBeUndefined()
    expect(NAV_ITEMS.some((i) => /chat/i.test(i.label))).toBe(false)
    for (const p of ['src/components/chat', 'src/context/ChatContext.jsx', 'scripts/chat-server.js', 'scripts/chat-store.js']) {
      expect(fs.existsSync(p), p).toBe(false)
    }
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((d) => d.startsWith('socket.io'))).toEqual([])
  })
})
