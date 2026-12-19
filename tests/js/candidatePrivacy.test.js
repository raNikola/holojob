// TD-02 privacy rule for the profile and the intelligence on the server: nothing new may leave the server. Three checks: no AI, redaction, gate or tailoring module can reach the
// candidate store (static); the profile the browser now reads from the server leaves none of its personal fields in any feature's AI context (behaviour); the store's own answers
// to the import carry counts and revisions, never a document (tests/js/db/candidateStore.test.js).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const files = (dir, test) => fs.readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && test(entry.name))
  .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name))

const NAMES = /candidate-store|candidate_docs|candidate_repo|candidateClient|legacyBrowserCopy|\/api\/candidate\b/

describe('no AI payload builder can reach the candidate store', () => {
  it('no AI, redaction, gate or tailoring module imports the store or the client, or names the table or its routes', () => {
    const builders = [
      ...files('src/modules/ai', (n) => n.endsWith('.js')),
      ...files('scripts', (n) => /^(ai-|run-ai|run-tailor)/.test(n) && n.endsWith('.js')),
      // competency_backup.py is the Python backup tool: it copies the stored documents into data/backups and back (held to that by the next test)
      ...files('python', (n) => n.endsWith('.py')).filter((f) => !path.relative(ROOT, f).split(path.sep).includes('storage') && !f.includes(`${path.sep}project_intelligence${path.sep}`) && !f.endsWith(`${path.sep}competency_backup.py`)),
      path.join(ROOT, 'scripts/api/routes/ai.js'),
    ]
    expect(builders.length).toBeGreaterThan(20)
    // run-tailor.js reads the flag and heals the projection files before a run; it never reads a document (tailoring reads the files like Python does).
    const offenders = builders.filter((file) => NAMES.test(fs.readFileSync(file, 'utf8').replace(/import \{ candidateEnabledOrFalse, demoModeOn, syncProjections \} from '\.\/candidate-store\.js'\n/, ''))).map((f) => path.relative(ROOT, f))
    expect(offenders).toEqual([])
  })

  it('the competency backup copies the documents to files and back and has no way to send them anywhere', () => {
    const text = fs.readFileSync(path.join(ROOT, 'python/match_engine/competency_backup.py'), 'utf8')
    expect(text).not.toMatch(/ai_gate|\bllm\b|urllib|requests\.|http|socket/)
    expect([...new Set(text.match(/candidate_repo\.\w+/g))].sort()).toEqual(['candidate_repo.FILES', 'candidate_repo.enabled', 'candidate_repo.restore', 'candidate_repo.rows'])
  })

  it('the project scan touches the store only to merge its findings into the intelligence, never to read a document for its prompt', () => {
    const text = fs.readFileSync(path.join(ROOT, 'python/project_intelligence/run_project_scan.py'), 'utf8')
    expect(text).not.toMatch(/candidate_repo\.(read|seed)\(/)
    expect((text.match(/candidate_repo/g) ?? []).length).toBeLessThanOrEqual(3)
  })

  it('the store is imported only by the routes, the writers that must go through it, the backup, reset and start-up code', () => {
    const importers = files('scripts', (n) => n.endsWith('.js')).filter((f) => /candidate-store/.test(fs.readFileSync(f, 'utf8')) && !f.endsWith('candidate-store.js')).map((f) => path.relative(ROOT, f)).sort()
    expect(importers).toEqual([
      'scripts/api/routes/projects.js',
      'scripts/api/routes/stores.js',
      'scripts/backup-handler.js',
      'scripts/job-list.js',
      'scripts/local-server.js',
      'scripts/profile-reset.js',
      'scripts/run-discovery.js',
      'scripts/run-rescrape.js',
      'scripts/run-tailor.js',
      'scripts/save-intelligence.js',
      'scripts/save-profile.js',
    ])
  })
})

const PERSONAL = {
  name: 'CANARY-NAME-8841', email: 'canary8841@example.com', phone: '+381 64 884 1884', link: 'https://linkedin.com/in/canary8841', raw: 'CANARY-RAW-CV-8841', answer: 'CANARY-ANSWER-8841', salary: 'CANARY-SALARY-8841',
}
const PROFILE = {
  basicProfile: { fullName: PERSONAL.name, email: PERSONAL.email, phone: PERSONAL.phone, location: 'Nis', currentRole: 'Product Manager', targetRoles: ['PM'], experienceYears: '9', salaryExpectation: PERSONAL.salary, linkedin: PERSONAL.link },
  resume: { rawText: PERSONAL.raw, parsedData: { skills: ['SQL'], projects: [], education: [], workExperience: [], certifications: [], links: [PERSONAL.link] } },
  repositories: { githubLinks: [PERSONAL.link], localRepoPaths: [] },
  questionnaire: { answers: [{ id: 1, answer: PERSONAL.answer }] },
  meta: { onboardingComplete: true, questionnaireVersion: '17' },
  cvLibrary: [],
}

describe('a profile read from the server', () => {
  beforeEach(() => {
    const items = new Map()
    vi.stubGlobal('localStorage', { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => { items.set(k, v) }, removeItem: (k) => { items.delete(k) } })
    vi.stubGlobal('window', new EventTarget())
    vi.resetModules()
  })
  afterEach(() => vi.unstubAllGlobals())

  it.each(['jobAnalysis', 'resumeEnhancement', 'coverLetter', 'interviewPrep', 'outreach', 'companyIntelligence', 'careerStrategy', 'skillGap', 'applicationStrategy', 'chat'])(
    '%s: none of the personal fields reaches the AI context',
    async (featureId) => {
      vi.doMock('../../src/utils/apiAvailability.js', () => ({ ensureApiAvailable: async () => true }))
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, enabled: true, profile: { rev: 1, doc: PROFILE }, intelligence: { rev: 1, profileRev: 1, stale: false, doc: { candidateSummary: 'A summary', meta: {} } } }) })))
      const client = await import('../../src/modules/candidate/candidateClient.js')
      await client.hydrateCandidate()
      expect(client.candidateActive()).toBe(true)
      const { buildAiContext } = await import('../../src/modules/ai/aiContextBuilder.js')
      const context = JSON.stringify(buildAiContext({ featureId, message: 'hello' }))
      for (const value of Object.values(PERSONAL)) expect(context).not.toContain(value)
    },
  )
})
