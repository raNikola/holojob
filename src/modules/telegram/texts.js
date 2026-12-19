/** What the owner reads about the Telegram connection (owner decision 2026-12-19); the server answers with these and the screen shows them. */
export const TELEGRAM_TEXTS = Object.freeze({
  token: 'Invalid bot token. Check the token and try again.',
  expired: 'Connection expired. Start again to get a new connection link.',
  network: 'Could not reach Telegram. Please try again.',
  webhook: 'This bot has an active webhook. Use a dedicated bot for Holojob.',
  conflict: 'This bot is being used by another application. Use a dedicated bot for Holojob.',
  test: 'Could not send a test message. Make sure you have started the bot.',
  cancelled: 'Connection cancelled.',
  connected: 'Telegram connected successfully.',
  store: 'Could not save the Telegram connection. Please try again.',
})

/** The message sent to the found chat before the owner confirms it. */
export const PAIRED_MESSAGE = 'Holojob: Telegram connection successful.'
