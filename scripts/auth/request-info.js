/**
 * What the app knows about where a request really came from (docs/plans/auth.md section 12.1).
 *
 * Forwarded headers are read ONLY when the socket peer is a trusted proxy (HOLOJOB_TRUSTED_PROXIES, comma list of IPs / CIDRs; default loopback). From anyone else they are ignored:
 * a device on the LAN cannot make a request look like HTTPS, nor invent a client address.
 *
 *   secure  the peer is trusted and X-Forwarded-Proto is non-empty with EVERY value "https" (a hop that saw plain HTTP makes the whole chain insecure)
 *   direct  a direct localhost connection (development, tests): no forwarded header at all, Host is localhost / 127.0.0.1 / [::1], the peer is loopback or a trusted proxy
 *   clientIp  trusted peer: the header named by HOLOJOB_CLIENT_IP_HEADER (for example CF-Connecting-IP) when set and valid, else the right-most X-Forwarded-For entry that is not a
 *             trusted proxy, else the peer; not trusted: the peer. Used for the login throttle and nothing else; never stored.
 *
 * `allowed` = secure or direct: the only requests that may log in or present a session cookie.
 */
import net from 'node:net'

const DEFAULT_PROXIES = '127.0.0.0/8,::1'
const FORWARDED = ['x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'forwarded', 'x-real-ip']

function normalizeAddress(value) {
  let text = String(value ?? '').trim()
  if (text.startsWith('[') && text.includes(']')) text = text.slice(1, text.indexOf(']'))
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(text)) text = text.slice(7)
  return text
}

/** A matcher for the configured list. A malformed entry is skipped (it would only ever trust less). */
export function parseTrusted(list = process.env.HOLOJOB_TRUSTED_PROXIES ?? DEFAULT_PROXIES) {
  const block = new net.BlockList()
  for (const raw of String(list).split(',').map((v) => v.trim()).filter(Boolean)) {
    try {
      const [addr, bits] = raw.split('/')
      const ip = normalizeAddress(addr)
      const family = net.isIPv6(ip) ? 'ipv6' : net.isIPv4(ip) ? 'ipv4' : null
      if (!family) continue
      if (bits === undefined) block.addAddress(ip, family)
      else if (/^\d+$/.test(bits) && Number(bits) <= (family === 'ipv4' ? 32 : 128)) block.addSubnet(ip, Number(bits), family)
    } catch { /* skipped */ }
  }
  return (address) => {
    const ip = normalizeAddress(address)
    const family = net.isIPv6(ip) ? 'ipv6' : net.isIPv4(ip) ? 'ipv4' : null
    return family ? block.check(ip, family) : false
  }
}

const isLoopback = (address) => {
  const ip = normalizeAddress(address)
  return ip === '::1' || /^127\./.test(ip)
}

function hostnameOf(host) {
  const text = String(host ?? '').trim().toLowerCase()
  if (text.startsWith('[')) return text.slice(0, text.indexOf(']') + 1)
  return text.replace(/:\d+$/, '')
}

const header = (req, name) => {
  const value = req.headers?.[name]
  return Array.isArray(value) ? value.join(',') : String(value ?? '')
}

export function describeRequest(req, { env = process.env } = {}) {
  const peer = normalizeAddress(req.socket?.remoteAddress)
  const trusted = parseTrusted(env.HOLOJOB_TRUSTED_PROXIES ?? DEFAULT_PROXIES)
  const trustedPeer = trusted(peer)

  const protoValues = header(req, 'x-forwarded-proto').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean)
  const secure = trustedPeer && protoValues.length > 0 && protoValues.every((v) => v === 'https')

  const anyForwarded = FORWARDED.some((name) => header(req, name) !== '') || Boolean(env.HOLOJOB_CLIENT_IP_HEADER && header(req, String(env.HOLOJOB_CLIENT_IP_HEADER).toLowerCase()))
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(hostnameOf(req.headers?.host))
  const direct = !anyForwarded && localHost && (isLoopback(peer) || trustedPeer)

  let clientIp = peer
  if (trustedPeer) {
    const named = env.HOLOJOB_CLIENT_IP_HEADER ? normalizeAddress(header(req, String(env.HOLOJOB_CLIENT_IP_HEADER).toLowerCase()).split(',')[0]) : ''
    if (named && net.isIP(named)) clientIp = named
    else {
      const chain = header(req, 'x-forwarded-for').split(',').map(normalizeAddress).filter(Boolean)
      for (let i = chain.length - 1; i >= 0; i -= 1) {
        if (!net.isIP(chain[i])) break // a malformed entry ends the walk: nothing to its left can be believed
        clientIp = chain[i]
        if (!trusted(chain[i])) break
      }
    }
  }
  return { peer, trustedPeer, secure, direct, allowed: secure || direct, clientIp }
}
