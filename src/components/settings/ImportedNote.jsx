/** What the server knows about one-time browser imports. It can never know how many browsers there are, so it never says "all". */
export default function ImportedNote({ imported }) {
  return (
    <p className="mb-2 text-sm text-stone-600 dark:text-stone-400">
      {imported
        ? `Imported from at least one browser (first ${new Date(imported.first).toLocaleDateString()}). The server cannot know how many browsers you use: run the dry run in each one.`
        : 'No import recorded yet. Records start with this version: a browser imported before it is recorded when you run its import again.'}
    </p>
  )
}
