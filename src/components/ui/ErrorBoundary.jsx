import { Component } from 'react'
import Alert from './Alert'

/** A render error below this stays here: the section says so, the rest of the screen keeps working. React has no hook for this, so it is a class. */
export default class ErrorBoundary extends Component {
  state = { error: null }

  static getDerivedStateFromError(error) {
    return { error }
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <Alert variant="error" title={`${this.props.title} could not be shown`}>
        {String(error?.message ?? error)}. The other settings still work; reload the page to try again.
      </Alert>
    )
  }
}
