// The ad-text scan split over worker threads (TD-18): reading and searching hundreds of megabytes of ad text is the one part of a list request that is pure
// processor work. The threads are started on the first large search, kept, and never hold the process open. Any failure rejects, and the caller scans in its
// own thread instead.
import os from 'node:os'
import { Worker } from 'node:worker_threads'

export const SCAN_THREADS = Math.max(1, Math.min(6, os.availableParallelism() - 2))

let workers = null
let nextId = 0
const waiting = new Map() // task id -> { resolve, reject, worker }

function drop(worker, why) {
  if (workers) workers = workers.filter((one) => one !== worker)
  for (const [id, task] of waiting) {
    if (task.worker !== worker) continue
    waiting.delete(id)
    task.reject(why)
  }
}

function start() {
  const worker = new Worker(new URL('./text-scan-worker.js', import.meta.url), { execArgv: [] })
  worker.on('message', ({ id, matches, error }) => {
    const task = waiting.get(id)
    if (!task) return
    waiting.delete(id)
    if (!waiting.size) for (const one of workers ?? []) one.unref()
    if (error) task.reject(new Error(error))
    else task.resolve(matches)
  })
  worker.on('error', (error) => drop(worker, error))
  worker.on('exit', () => drop(worker, new Error('a scan thread ended')))
  worker.unref()
  return worker
}

/** The ids per term over `ranges` of rowids, one task per range: `matches[term index]` in the order of the ranges. */
export async function scanInThreads(file, terms, ranges) {
  workers ??= []
  while (workers.length < Math.min(SCAN_THREADS, ranges.length)) workers.push(start())
  const parts = await Promise.all(ranges.map(([from, to], i) => new Promise((resolve, reject) => {
    const worker = workers[i % workers.length]
    const id = (nextId += 1)
    waiting.set(id, { resolve, reject, worker })
    worker.ref() // a waiting request keeps the process alive; an idle pool does not
    worker.postMessage({ id, file, terms, from, to })
  })))
  return terms.map((_, t) => parts.flatMap((part) => part[t]))
}

/** For tests: end the threads. */
export async function stopScanThreads() {
  const ending = workers ?? []
  workers = null
  await Promise.all(ending.map((worker) => worker.terminate()))
}
