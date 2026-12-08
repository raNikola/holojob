import { matchDetails } from '../../modules/jobs/qualification'

/** Job Details: what of the ad's mandatory requirements the profile confirms, partly meets, misses or does not say (owner spec 2026-12-08). */
export default function MatchSection({ job }) {
  const details = matchDetails(job)
  if (!details) return null
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">Match with your profile</h3>
      <p className="text-sm text-stone-700 dark:text-stone-300">{details.summary}</p>
      {details.notes.map((note) => (
        <p key={note} className="text-sm text-amber-700 dark:text-amber-300">Check: {note}.</p>
      ))}
      {details.stale && <p className="text-xs text-stone-500">Judged against an earlier version of your profile or an earlier model.</p>}
      {details.marksElsewhere && <p className="text-xs text-stone-500">Open full details to see each requirement.</p>}
      {details.groups.map((group) => (
        <div key={group.status}>
          <h4 className="text-xs font-medium uppercase tracking-wide text-stone-500">{group.title} ({group.items.length})</h4>
          <ul className="list-disc pl-5 text-sm text-stone-700 dark:text-stone-300">
            {group.items.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}
          </ul>
        </div>
      ))}
    </section>
  )
}
