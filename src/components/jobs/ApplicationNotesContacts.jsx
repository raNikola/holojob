import { useState } from 'react'
import Button from '../ui/Button'
import Input from '../ui/Input'
import Textarea from '../ui/Textarea'
import { Notify } from '../../context/ToastContext'
import { addContact, describeError, editNote, otherContacts, removeNote, updateContact } from '../../modules/applications/trackerController'

/** Runs one write and keeps its error and busy flag. The cache replaces the application on success, so the list re-renders itself. */
function useWrite() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const run = async (call) => {
    setBusy(true)
    setError(null)
    try {
      await call()
      return true
    } catch (e) {
      setError(describeError(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run }
}

function NoteRow({ appId, note }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(note.text)
  const { busy, error, run } = useWrite()
  if (!editing) {
    return (
      <li className="flex items-start justify-between gap-2">
        <span><span className="text-xs text-stone-500">{note.date}</span> {note.text}</span>
        <span className="flex shrink-0 gap-1">
          <Button variant="ghost" className="!min-h-0 !px-2 !py-1 text-xs" onClick={() => { setText(note.text); setEditing(true) }} aria-label={`Edit the note of ${note.date}`}>Edit</Button>
          <Button variant="ghost" className="!min-h-0 !px-2 !py-1 text-xs" disabled={busy} onClick={() => window.confirm('Remove this note? It stays in History, marked as voided.') && run(() => removeNote(appId, note))} aria-label={`Remove the note of ${note.date}`}>Remove</Button>
        </span>
      </li>
    )
  }
  return (
    <li className="space-y-2">
      <Textarea label={`Note of ${note.date}`} value={text} onChange={(e) => setText(e.target.value)} rows={3} />
      <Notify when={error} kind="failed" title="Failed to save note">{error}</Notify>
      <div className="flex gap-2">
        <Button variant="secondary" disabled={busy} onClick={async () => { if (await run(() => editNote(appId, note, text))) setEditing(false) }}>Save note</Button>
        <Button variant="secondary" disabled={busy} onClick={() => setEditing(false)}>Cancel</Button>
      </div>
    </li>
  )
}

/** The notes of one application, each editable. An edit keeps the old text in History (voided). */
export function NotesList({ appId, notes }) {
  if (!notes.length) return null
  return (
    <ul className="space-y-2 text-sm text-stone-700 dark:text-stone-300" aria-label="Notes">
      {notes.map((note) => <NoteRow key={note.eventId} appId={appId} note={note} />)}
    </ul>
  )
}

const EMPTY = { role: '', name: '', email: '', linkedin: '' }

function ContactForm({ initial, submitLabel, onSubmit, onCancel }) {
  const [fields, setFields] = useState(initial)
  const { busy, error, run } = useWrite()
  const set = (key) => (e) => setFields((prev) => ({ ...prev, [key]: e.target.value }))
  return (
    <div className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <Input label="Role (for example hiring manager)" value={fields.role} onChange={set('role')} />
        <Input label="Name" value={fields.name} onChange={set('name')} />
        <Input label="E-mail" value={fields.email} onChange={set('email')} />
        <Input label="LinkedIn" value={fields.linkedin} onChange={set('linkedin')} />
      </div>
      <Notify when={error} kind="failed" title="Failed to save contact">{error}</Notify>
      <div className="flex gap-2">
        <Button variant="secondary" disabled={busy} onClick={async () => { if (await run(() => onSubmit(fields))) onCancel() }}>{submitLabel}</Button>
        <Button variant="secondary" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

function ContactRow({ appId, contact }) {
  const [editing, setEditing] = useState(false)
  if (editing) {
    return (
      <li>
        <ContactForm
          initial={{ role: contact.role ?? '', name: contact.name ?? '', email: contact.email ?? '', linkedin: contact.linkedin ?? '' }}
          submitLabel="Save contact" onSubmit={(fields) => updateContact(appId, contact, fields)} onCancel={() => setEditing(false)}
        />
      </li>
    )
  }
  return (
    <li className="flex items-start justify-between gap-2">
      <span>
        <span className="font-medium">{contact.name || contact.email || contact.linkedin}</span>
        {contact.role ? <span className="text-stone-500"> · {contact.role}</span> : null}
        {[contact.email, contact.linkedin].filter((v) => v && v !== (contact.name || contact.email)).map((v) => <span key={v} className="block text-xs text-stone-600 dark:text-stone-400">{v}</span>)}
      </span>
      <Button variant="ghost" className="!min-h-0 !px-2 !py-1 text-xs" onClick={() => setEditing(true)} aria-label={`Edit ${contact.name || 'contact'}`}>Edit</Button>
    </li>
  )
}

/** Every contact except the recruiter, whose fields are in the form above, and "Add contact". Minimal: role, name, e-mail, LinkedIn. */
export function ContactsList({ appId, folded }) {
  const [adding, setAdding] = useState(false)
  const others = otherContacts(folded)
  return (
    <div className="space-y-2 text-sm">
      <span className="block text-sm font-medium text-stone-700 dark:text-stone-300">Other contacts{others.length ? ` (${others.length})` : ''}</span>
      {others.length > 0 && <ul className="space-y-2 text-stone-700 dark:text-stone-300">{others.map((c) => <ContactRow key={c.contactId} appId={appId} contact={c} />)}</ul>}
      {adding
        ? <ContactForm initial={EMPTY} submitLabel="Add contact" onSubmit={(fields) => addContact(appId, fields)} onCancel={() => setAdding(false)} />
        : <Button variant="secondary" onClick={() => setAdding(true)}>Add contact</Button>}
    </div>
  )
}
