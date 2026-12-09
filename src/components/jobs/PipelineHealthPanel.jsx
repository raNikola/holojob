import { CheckCircle2, AlertCircle } from 'lucide-react'
import Card from '../ui/Card'
import { healthTiles } from '../../modules/jobs/pipelineView'

function Tile({ label, ready, count }) {
  return (
    <div className="rounded-lg border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-900">
      <div className="flex items-center gap-2">
        {ready ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <AlertCircle className="h-4 w-4 text-amber-500" />}
        <span className="text-sm font-medium text-stone-800 dark:text-stone-200">{label}</span>
      </div>
      <p className="mt-1 text-xs text-stone-500">{ready ? 'Ready' : 'Missing'}{count != null ? ` · ${count}` : ''}</p>
    </div>
  )
}

/** What the pipeline needs and has: the profile, the candidate intelligence, the job list and the scored list (`healthTiles`). A run's own progress is shown beside its buttons. */
export default function PipelineHealthPanel({ health }) {
  return (
    <Card title="Pipeline health" className="!p-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {healthTiles(health).map((tile) => <Tile key={tile.id} {...tile} />)}
      </div>
    </Card>
  )
}
