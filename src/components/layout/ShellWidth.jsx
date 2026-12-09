import { createContext, useContext, useLayoutEffect } from 'react'

/**
 * The page box (owner decision 2026-12-09). AppShell holds every screen in one centered box, `SHELL_BOX_CLASS` (max-w-6xl = 1152 px). A screen that needs the whole
 * width (the Jobs list, Applications) opts out with ONE call, `useFullWidth()`, while it is shown. Nothing else sets a page width: no screen carries a max width of its own
 * for the page (a form column inside the box, like Settings' max-w-4xl, is a column and not the page).
 */
export const SHELL_BOX_CLASS = 'mx-auto w-full min-w-0 max-w-6xl'
export const SHELL_FULL_CLASS = 'w-full min-w-0'

export const ShellWidthContext = createContext(null)

/** The shell's class for the page box. */
export const shellWidthClass = (fullWidth) => (fullWidth ? SHELL_FULL_CLASS : SHELL_BOX_CLASS)

/**
 * Opt the calling screen out of the box while it is mounted (and `enabled`). A layout effect, so the first paint of the screen is already full width and a switch between
 * two screens never shows the box in between. Without a shell (a test, an embedded screen) it does nothing.
 */
export function useFullWidth(enabled = true) {
  const setFullWidth = useContext(ShellWidthContext)
  useLayoutEffect(() => {
    if (!enabled || !setFullWidth) return undefined
    setFullWidth(true)
    return () => setFullWidth(false)
  }, [enabled, setFullWidth])
}
