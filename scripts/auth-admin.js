/**
 * The owner's account tool (docs/plans/auth.md 4.8). The only way an account is made or its password reset: no route does either.
 *
 *   podman exec -it holojob node scripts/auth-admin.js create-account [--username NAME]   the first and only account (refused when one exists)
 *   podman exec -it holojob node scripts/auth-admin.js reset-password                      a forgotten password: sets a new one and ends every session
 *   podman exec -it holojob node scripts/auth-admin.js revoke-sessions                     ends every session (a lost phone, nobody signed in elsewhere)
 *   podman exec -it holojob node scripts/auth-admin.js list-sessions                       device label and times of the live sessions
 *   podman exec -it holojob node scripts/auth-admin.js status                              counts only
 *
 * The password is typed at a terminal with echo off, twice. It is never taken from an argument, an environment variable, a pipe or a file, and it is never printed or logged.
 * The data folder is HOLOJOB_DATA_DIR or data/. Node never migrates an existing database: run scripts/migrate_sqlite.py first (a missing database is created, empty and current).
 * The server keeps serving while this runs; a request in flight is not affected.
 */
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dataDir } from './data-dir.js'
import { connect } from './db/connect.js'
import { closeStoreDbs } from './db/storage.js'
import { createAuthPepper, getAuthPepper } from './secret-store.js'
import { hashPassword, passwordProblem } from './auth/password.js'
import { normalizeUsername } from './auth/service.js'
import { AuthUnavailable, authDb, counts, createAccount, getAccount, listSessions, revokeAll, setPasswordHash } from './auth/store.js'

const COMMANDS = ['create-account', 'reset-password', 'revoke-sessions', 'list-sessions', 'status']

/** One line of hidden input from a terminal. */
export function readHidden(promptText, { stdin = process.stdin, stderr = process.stderr } = {}) {
  return new Promise((resolve, reject) => {
    if (!stdin.isTTY) {
      reject(new Error('this needs a terminal (use podman exec -it)'))
      return
    }
    stderr.write(promptText)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let value = ''
    const finish = (fn, arg) => {
      stdin.removeListener('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
      stderr.write('\n')
      fn(arg)
    }
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return finish(resolve, value)
        if (ch === '\u0003') return finish(reject, new Error('cancelled'))
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1)
        else if (ch >= ' ') value += ch
      }
      return undefined
    }
    stdin.on('data', onData)
  })
}

function readLine(promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
    rl.question(promptText, (answer) => { rl.close(); resolve(answer) })
  })
}

function openOrCreate() {
  const file = path.join(dataDir(), 'db', 'holojob.db')
  if (!fs.existsSync(file)) connect(file).close() // a brand-new database is made current by connect()
  return authDb() // an existing one must already be current: AuthUnavailable otherwise
}

/**
 * Runs one command. `io` = { readPassword(prompt), readLine(prompt), out(text), err(text) }; the tests pass fakes, the CLI passes the terminal.
 * Returns the exit code. Nothing it prints contains a password, a hash, a token or the pepper.
 */
export async function run(argv, io) {
  const [command, ...rest] = argv
  if (!COMMANDS.includes(command)) {
    io.err(`usage: auth-admin.js ${COMMANDS.join(' | ')}`)
    return 2
  }
  try {
    const db = openOrCreate()
    const account = getAccount(db)

    if (command === 'status') {
      const c = counts({ db })
      io.out(`account: ${c.account ? 'yes' : 'no'}; live sessions: ${c.sessions}; pepper: ${getAuthPepper() ? 'present' : 'missing'}`)
      return 0
    }
    if (command === 'list-sessions') {
      for (const s of listSessions({ db })) io.out(`#${s.id}  ${s.device}  signed in ${s.createdAt}  last seen ${s.lastSeenAt}  ends ${s.expiresAt}`)
      io.out(`${listSessions({ db }).length} live session(s)`)
      return 0
    }
    if (command === 'revoke-sessions') {
      io.out(`ended ${revokeAll({ db })} session(s)`)
      return 0
    }

    if (command === 'create-account') {
      if (account) {
        io.err('refused: an account exists already (there is one account per instance). To change its password use reset-password.')
        return 1
      }
      const flag = rest.indexOf('--username')
      const given = flag >= 0 ? rest[flag + 1] : await io.readLine('username: ')
      const username = normalizeUsername(given ?? '')
      if (!/^[a-z0-9][a-z0-9._@-]{1,62}$/.test(username)) {
        io.err('refused: the username must be 2 to 63 characters: letters, digits, dot, dash, underscore or @.')
        return 1
      }
      const password = await askNewPassword(io, username)
      if (password === null) return 1
      createAuthPepper() // kept when it exists already
      const pepper = getAuthPepper()
      if (!pepper) {
        io.err('refused: the password pepper (data/secrets/auth.json) exists but cannot be read')
        return 1
      }
      createAccount({ username, passwordHash: await hashPassword(password, pepper), db })
      io.out('account created. Sign in at the app.')
      return 0
    }

    // reset-password
    if (!account) {
      io.err('refused: there is no account yet. Use create-account.')
      return 1
    }
    const password = await askNewPassword(io, account.username)
    if (password === null) return 1
    createAuthPepper() // a lost pepper file is replaced only here, with the new password
    const pepper = getAuthPepper()
    if (!pepper) {
      io.err('refused: the password pepper (data/secrets/auth.json) exists but cannot be read')
      return 1
    }
    const ended = setPasswordHash({ passwordHash: await hashPassword(password, pepper), revoke: 'all', kind: 'password_reset', db })
    io.out(`password reset; ended ${ended} session(s). Sign in again on every device.`)
    return 0
  } catch (err) {
    io.err(err instanceof AuthUnavailable
      ? 'refused: the database is not current. Run scripts/migrate_sqlite.py first (it takes a snapshot).'
      : `failed: ${err?.name ?? 'Error'}${err?.message && !/password/i.test(err.message) ? ` (${String(err.message).slice(0, 120)})` : ''}`)
    return 1
  } finally {
    closeStoreDbs()
  }
}

async function askNewPassword(io, username) {
  const first = await io.readPassword('new password: ')
  const problem = passwordProblem(first, username)
  if (problem) {
    io.err(`refused: ${problem}`)
    return null
  }
  const second = await io.readPassword('again: ')
  if (first !== second) {
    io.err('refused: the two entries differ.')
    return null
  }
  return first
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href && path.basename(fileURLToPath(import.meta.url)) === 'auth-admin.js') {
  const code = await run(process.argv.slice(2), {
    readPassword: (prompt) => readHidden(prompt),
    readLine,
    out: (text) => console.log(text),
    err: (text) => console.error(text),
  }).catch((err) => { console.error(`failed: ${err.message}`); return 1 })
  process.exit(code)
}
