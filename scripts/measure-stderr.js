/**
 * A failed child's stderr, fit to keep in a measurement result (owner brief 2026-12-19): the whole report of the crash, not its last line, bounded and without
 * values of the data. Node prints the failing source line, and for a JSON.parse that line is the parsed text itself; error messages quote values.
 */

const HEAD = 4000
const TAIL = 12000
const LONG = 300

function cleanLine(line) {
  if (line.length > LONG) return `<long line, ${line.length} characters, left out>`
  return line
    .replace(/(SyntaxError: ).*JSON.*/, '$1<JSON message left out>')
    .replace(/\bhttps?:\/\/[^\s"'`<>]+/g, '<url>')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>')
    .replace(/(["'`])((?:\\.|(?!\1)[^\\])*)\1/g, (whole, quote, inner) => (/^[\w.$/:-]{0,40}$/.test(inner) ? whole : `${quote}<left out>${quote}`))
}

export function keptStderr(text) {
  const lines = String(text ?? '').trim().split('\n')
  const out = []
  for (let i = 0; i < lines.length; i += 1) {
    out.push(cleanLine(lines[i]))
    // "undefined:1" or "<anonymous_script>:1" is followed by the text that was being parsed
    if (/^(undefined|<anonymous_script>|evalmachine\S*):\d+$/.test(lines[i])) { out.push('<the parsed text, left out>'); i += 1 }
  }
  const kept = out.join('\n')
  return kept.length <= HEAD + TAIL ? kept : `${kept.slice(0, HEAD)}\n<${kept.length - HEAD - TAIL} characters left out>\n${kept.slice(-TAIL)}`
}

/** What the result says about a child that did not exit 0. */
export function failedChild({ status, signal, stderr, error }) {
  const lines = String(stderr ?? '').trim().split('\n')
  const said = lines.find((line) => /FATAL ERROR|^\w*(Error|Exception)\b|^ABORT|Error \[?\w*\]?:/.test(line.trim()))
  return { failed: cleanLine((said ?? error?.message ?? `exit ${status ?? signal}`).trim()), status, signal, stderr: keptStderr(stderr) }
}
