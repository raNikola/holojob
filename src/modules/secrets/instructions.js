/**
 * How to get each secret of Settings > Secrets and keys: every text and link in one place.
 * Links and page names are from each provider's own documentation (docs/plans/secrets-screen.md, read 2026-12-19).
 */

const createKey = (where, page, button) => [
  `Sign in to ${where}.`,
  `Open the ${page} page.`,
  button,
  'Copy the key (it may be shown only once) and paste it into Holojob.',
]

export const PROVIDER_NAMES = Object.freeze({ openai: 'OpenAI', openrouter: 'OpenRouter', claude: 'Claude', gemini: 'Gemini' })

export const INSTRUCTIONS = Object.freeze({
  openai: {
    linkLabel: 'How to get a key',
    steps: createKey('the OpenAI Platform', 'API keys', 'Create a new API key.'),
    link: { label: 'OpenAI API keys', url: 'https://platform.openai.com/api-keys' },
  },
  openrouter: {
    linkLabel: 'How to get a key',
    steps: createKey('OpenRouter', 'API keys', 'Create a key: give it a name and, if you want, a credit limit.'),
    link: { label: 'OpenRouter API keys', url: 'https://openrouter.ai/keys' },
  },
  claude: {
    linkLabel: 'How to get a key',
    steps: createKey('the Claude Console', 'API keys', 'Click "Create key" (if other ways to connect are offered first, click "Somewhere else").'),
    note: 'This is an Anthropic API key, not your account password or a browser session.',
    link: { label: 'Claude Console API keys', url: 'https://platform.claude.com/keys/api-keys' },
  },
  gemini: {
    linkLabel: 'How to get a key',
    steps: createKey('Google AI Studio', 'API Keys', 'Click "Create API key".'),
    link: { label: 'Google AI Studio API keys', url: 'https://aistudio.google.com/api-keys' },
  },
  telegram: {
    linkLabel: 'How to connect',
    steps: [
      'Open BotFather in Telegram and send /newbot.',
      'Follow its questions, then copy the bot token it gives you.',
      'Paste the token into Holojob.',
      'Open your bot with the connection link and press Start.',
      'Confirm the connection in Holojob.',
    ],
    note: 'Holojob detects your chat automatically; you do not enter a chat ID.',
    link: { label: 'Open BotFather', url: 'https://t.me/botfather' },
  },
  linkedin: {
    linkLabel: 'How to get a cookie',
    steps: [
      'Sign in to your own LinkedIn account.',
      'Open the browser developer tools and find the cookies of www.linkedin.com (Chrome: Application > Storage > Cookies; Firefox: Storage > Cookies).',
      'Find the cookie named li_at.',
      'Copy only its value and paste it into Holojob.',
    ],
    warning: 'This cookie grants access to your LinkedIn session. Never share it. Automation using a personal LinkedIn account may result in account restrictions.',
    note: 'This configures the Holojob integration; it is not an official LinkedIn API.',
    link: { label: "LinkedIn's cookie table", url: 'https://www.linkedin.com/legal/l/cookie-table' },
  },
})
