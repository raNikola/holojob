// TD-02 privacy rule: the owner's per-ad data (notes, extra links, source URL, outreach, AI insights, tailored files) is never read by an AI payload builder.
// Two checks: no AI module can reach the store (static), and a row that carries every owner field leaves none of its values in any feature's context or redaction hints (behaviour).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildAiContext, buildAiRedactionHints } from '../../src/modules/ai/aiContextBuilder.js'
import { loadJobs, saveJobs } from '../../src/modules/jobs/jobStorage.js'
import { invalidateJobs } from '../../src/modules/jobs/jobsStore.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const files = (dir, test) => fs.readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && test(entry.name))
  .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name))

describe('no AI payload builder can reach the owner data', () => {
  it('no AI, redaction, gate or tailoring module imports the owner-data store or names its table or routes', () => {
    const builders = [
      ...files('src/modules/ai', (n) => n.endsWith('.js')),
      ...files('scripts', (n) => /^(ai-|run-ai|run-tailor)/.test(n) && n.endsWith('.js')),
      ...files('python', (n) => n.endsWith('.py')).filter((f) => !path.relative(ROOT, f).split(path.sep).includes('storage') && !f.includes(`${path.sep}tests${path.sep}`)),
      path.join(ROOT, 'scripts/api/routes/ai.js'),
    ]
    expect(builders.length).toBeGreaterThan(20)
    const offenders = builders.filter((file) => /ad-owner-store|ad_owner_data|ownerData|jobs\/owner/.test(fs.readFileSync(file, 'utf8'))).map((f) => path.relative(ROOT, f))
    expect(offenders).toEqual([])
  })
})

const items = new Map()
const CANARY = 'OWNER-CANARY-5502'
const CONTACT = 'CONTACT-IDENT-5502' // a contact's name and e-mail go into the redaction hints on purpose (the server strips them from the prompt); nothing else does
const OWNER_ROW = {
  jobId: 'owner-1', title: 'Product Manager', company: 'Acme', location: 'Remote', status: 'saved', description: 'Own the roadmap.', matchScore: 70, jobUrl: 'https://acme.example/jobs/1',
  notes: `${CANARY} note`, extraLinks: [{ url: `https://${CANARY}.example/x`, label: `${CANARY} label` }], sourceUrl: `https://${CANARY}.example/source`, sourceChoice: `${CANARY}-choice`,
  outreach: { status: 'sent', contacts: [{ name: `${CONTACT} Name`, email: `${CONTACT}@example.com`, notes: `${CANARY} contact note` }], activity: [{ type: 'message', date: '2026-12-01', text: `${CANARY} text` }] },
  aiInsights: { jobAnalysis: { summary: `${CANARY} insight` } }, tailoredAssets: { generatedAt: '2026-12-01', resumeMd: `${CANARY} resume text`, resumePdf: `${CANARY}.pdf` }, keptRescoredAt: '2026-12-02',
}

describe('a row that carries every owner field', () => {
  beforeEach(() => {
    items.clear()
    vi.stubGlobal('localStorage', { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => { items.set(k, v) }, removeItem: (k) => { items.delete(k) } })
    vi.stubGlobal('window', new EventTarget())
    saveJobs({ meta: null, jobs: [OWNER_ROW], filters: {}, importedAt: null })
    invalidateJobs()
  })

  it.each(['jobAnalysis', 'resumeEnhancement', 'coverLetter', 'interviewPrep', 'outreach', 'companyIntelligence', 'careerStrategy', 'skillGap', 'applicationStrategy', 'chat'])(
    '%s: none of the owner values reaches the context or the redaction hints',
    (featureId) => {
      const job = loadJobs().jobs[0]
      expect(job.notes).toContain(CANARY) // the row does carry them
      const context = JSON.stringify(buildAiContext({ featureId, job, message: 'hello' }))
      const hints = JSON.stringify(buildAiRedactionHints({ job }))
      expect(context).not.toContain(CANARY)
      expect(context).not.toContain(CONTACT) // the prompt has no contact identifier at all
      expect(hints).not.toContain(CANARY) // only the contact's identifiers (to be stripped) are in the hints, never a note, link, insight or text
    },
  )
})
