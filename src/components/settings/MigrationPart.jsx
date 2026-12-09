/** One block inside the Data migration card (DataMigrationPanel): a small heading and the block's own controls. */
export default function MigrationPart({ title, children }) {
  return (
    <div className="border-t border-stone-200 pt-4 first:border-t-0 first:pt-0 dark:border-stone-800">
      <h4 className="mb-2 text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</h4>
      {children}
    </div>
  )
}
