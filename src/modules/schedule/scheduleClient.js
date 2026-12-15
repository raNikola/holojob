/** Browser side of the Scheduled runs routes (scripts/schedules-handler.js). The browser holds no copy: the server keeps the schedules and what the scheduler evaluated. */

async function call(fetchImpl, init) {
  try {
    const res = await fetchImpl('/api/schedules', init)
    const data = await res.json().catch(() => ({}))
    return { ok: res.ok, status: res.status, data }
  } catch (e) {
    return { ok: false, status: 0, data: { error: e.message } }
  }
}

/** { schedules, state: { <id>: { evaluated, next, last } }, costHistory, now }: the configuration and, apart from it, what the scheduler did. */
export function fetchSchedules(fetchImpl = globalThis.fetch) {
  return call(fetchImpl)
}

/** Sends configuration only (`toConfig`); the runtime fields are the scheduler's and are never sent back. */
export function saveSchedules(schedules, toConfig, fetchImpl = globalThis.fetch) {
  return call(fetchImpl, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ schedules: schedules.map(toConfig) }) })
}
