import { request } from '../ai/secretsClient.js'

const PAIRING = '/api/telegram/pairing'

/** The connected bot's @username, asked from Telegram once for a connection made before it was stored. */
export const fetchTelegramBot = (fetchImpl = globalThis.fetch) => request('GET', '/api/telegram/bot', null, fetchImpl)

export const startPairing = (body, fetchImpl = globalThis.fetch) => request('POST', PAIRING, body, fetchImpl)
export const fetchPairing = (id, fetchImpl = globalThis.fetch) => request('GET', `${PAIRING}/${id}`, null, fetchImpl)
export const confirmPairing = (id, fetchImpl = globalThis.fetch) => request('POST', `${PAIRING}/${id}/confirm`, {}, fetchImpl)
export const cancelPairing = (id, fetchImpl = globalThis.fetch) => request('DELETE', `${PAIRING}/${id}`, null, fetchImpl)

/** The existing "Send test" of the notifications. */
export const sendTelegramTest = (fetchImpl = globalThis.fetch) => request('POST', '/api/notifications/test', { channel: 'telegram' }, fetchImpl)
