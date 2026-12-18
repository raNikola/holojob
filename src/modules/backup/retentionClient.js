/** Old backups (Settings > Data & backups): the list the server would remove, the number to keep, and the confirmed removal. */
async function answer(res) {
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const error = new Error(body.message || 'The backups could not be read.')
    error.code = body.error
    throw error
  }
  return body
}

const send = (url, method, payload) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })

export const fetchRetention = async () => answer(await fetch('/api/backups/retention'))
export const saveKeep = async (keep) => answer(await send('/api/backups/retention', 'PUT', { keep }))
export const applyRetention = async (previewSha) => answer(await send('/api/backups/retention/apply', 'POST', { confirm: true, previewSha }))
