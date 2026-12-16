// What the app believes about a request (docs/plans/auth.md 12.1): forwarded headers count only from a trusted proxy.
import { describe, expect, it } from 'vitest'
import { defaultGateway, describeRequest, ownAddresses, parseTrusted } from '../../../scripts/auth/request-info.js'

const req = (peer, headers = {}) => ({ socket: { remoteAddress: peer }, headers: { host: 'holojob.example', ...headers } })
const env = (extra = {}) => ({ HOLOJOB_TRUSTED_PROXIES: '127.0.0.0/8,::1,10.89.0.1', ...extra })

describe('trusted proxy list', () => {
  it('matches addresses and subnets, v4-mapped v6 included, and ignores junk', () => {
    const trusted = parseTrusted('10.0.0.0/8, ::1, not-an-ip, 192.168.1.1/99')
    expect(trusted('10.4.4.4')).toBe(true)
    expect(trusted('::ffff:10.4.4.4')).toBe(true)
    expect(trusted('::1')).toBe(true)
    expect(trusted('192.168.1.1')).toBe(false)
    expect(trusted('11.0.0.1')).toBe(false)
    expect(trusted('')).toBe(false)
  })
})

describe('secure and direct', () => {
  it('HTTPS needs a trusted peer and every X-Forwarded-Proto value https', () => {
    expect(describeRequest(req('10.89.0.1', { 'x-forwarded-proto': 'https' }), { env: env() }).secure).toBe(true)
    expect(describeRequest(req('10.89.0.1', { 'x-forwarded-proto': 'https, https' }), { env: env() }).secure).toBe(true)
    expect(describeRequest(req('10.89.0.1', { 'x-forwarded-proto': 'https, http' }), { env: env() }).secure).toBe(false)
    expect(describeRequest(req('10.89.0.1', { 'x-forwarded-proto': 'http' }), { env: env() }).secure).toBe(false)
    expect(describeRequest(req('10.89.0.1'), { env: env() }).secure).toBe(false)
  })
  it('a device that is not a trusted proxy cannot claim HTTPS', () => {
    const info = describeRequest(req('192.168.1.50', { 'x-forwarded-proto': 'https' }), { env: env() })
    expect(info).toMatchObject({ secure: false, allowed: false, trustedPeer: false })
  })
  it('plain HTTP is accepted only for a direct localhost connection', () => {
    expect(describeRequest(req('127.0.0.1', { host: 'localhost:5173' }), { env: env() }).allowed).toBe(true)
    expect(describeRequest(req('::1', { host: '[::1]:5173' }), { env: env() }).direct).toBe(true)
    expect(describeRequest(req('::ffff:127.0.0.1', { host: '127.0.0.1' }), { env: env() }).direct).toBe(true)
    expect(describeRequest(req('10.89.0.1', { host: 'localhost:3073' }), { env: env() }).direct).toBe(true) // the podman forward of 127.0.0.1:3073
    expect(describeRequest(req('127.0.0.1', { host: 'holojob.void' }), { env: env() }).allowed).toBe(false) // another name over plain HTTP
    expect(describeRequest(req('192.168.1.50', { host: 'localhost' }), { env: env() }).allowed).toBe(false) // a LAN device, whatever it says
    expect(describeRequest(req('127.0.0.1', { host: 'localhost', 'x-forwarded-for': '8.8.8.8' }), { env: env() }).direct).toBe(false) // forwarded: not direct
  })
})

describe('the real client address', () => {
  it('is the socket address unless the peer is a trusted proxy', () => {
    expect(describeRequest(req('192.168.1.50', { 'x-forwarded-for': '8.8.8.8' }), { env: env() }).clientIp).toBe('192.168.1.50')
    expect(describeRequest(req('10.89.0.1'), { env: env() }).clientIp).toBe('10.89.0.1')
  })
  it('behind a trusted proxy takes the right-most forwarded address that is not a proxy, so a client cannot choose it', () => {
    expect(describeRequest(req('10.89.0.1', { 'x-forwarded-for': '203.0.113.9' }), { env: env() }).clientIp).toBe('203.0.113.9')
    expect(describeRequest(req('10.89.0.1', { 'x-forwarded-for': '6.6.6.6, 203.0.113.9, 127.0.0.1' }), { env: env() }).clientIp).toBe('203.0.113.9') // 6.6.6.6 is whatever the client wrote
    expect(describeRequest(req('10.89.0.1', { 'x-forwarded-for': '203.0.113.9, junk' }), { env: env() }).clientIp).toBe('10.89.0.1')
  })
  it('uses the configured header (Cloudflare) only from a trusted peer, and only when it is an address', () => {
    const e = env({ HOLOJOB_CLIENT_IP_HEADER: 'CF-Connecting-IP' })
    expect(describeRequest(req('10.89.0.1', { 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': '203.0.113.9' }), { env: e }).clientIp).toBe('198.51.100.7')
    expect(describeRequest(req('192.168.1.50', { 'cf-connecting-ip': '198.51.100.7' }), { env: e }).clientIp).toBe('192.168.1.50')
    expect(describeRequest(req('10.89.0.1', { 'cf-connecting-ip': 'nonsense', 'x-forwarded-for': '203.0.113.9' }), { env: e }).clientIp).toBe('203.0.113.9')
  })
})

describe('the container gateway', () => {
  const table = (gw) => `Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\neth0\t00000000\t${gw}\t0003\t0\t0\t100\t00000000\t0\t0\t0\neth0\t0059090A\t00000000\t0001\t0\t0\t100\t00FFFFFF\t0\t0\t0`
  it('is read from the route table (little-endian hex), and is absent without one', () => {
    expect(defaultGateway(() => table('0159090A'))).toBe('10.9.89.1')
    expect(defaultGateway(() => table('00000000'))).toBeNull()
    expect(defaultGateway(() => { throw new Error('no such file') })).toBeNull()
    expect(defaultGateway(() => 'garbage')).toBeNull()
  })
  it('the container\'s own non-loopback addresses are listed (the pasta forwarder), link-local and internal ones are not', () => {
    const interfaces = () => ({ lo: [{ address: '127.0.0.1', internal: true }], eth0: [{ address: '192.168.50.20', internal: false }, { address: 'fe80::1', internal: false }], none: undefined })
    expect(ownAddresses(interfaces)).toEqual(['192.168.50.20'])
    expect(ownAddresses(() => { throw new Error('x') })).toEqual([])
  })
})
