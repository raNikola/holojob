import { Component } from 'react'
import Alert from './Alert'
import Button from './Button'

/**
 * The last line under a render error: the app, or one screen of it (give that one a `key`, so another screen starts clean).
 * The text is fixed. The error's own message is never shown: it can quote the owner's data.
 */
export default class AppErrorBoundary extends Component {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    const reload = this.props.onReload ?? (() => window.location.reload())
    return (
      <div className="mx-auto max-w-xl p-6">
        <Alert variant="error" title="This screen could not be shown">
          <p className="mb-3">Something went wrong while drawing it. Reload the page to try again.</p>
          <Button variant="secondary" onClick={reload}>Reload</Button>
        </Alert>
      </div>
    )
  }
}
