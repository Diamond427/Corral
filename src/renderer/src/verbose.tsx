import { createContext, useContext, type ReactNode } from 'react'

/** Settings → Verbose: when off, instructions, examples and long placeholders are hidden. */
export const VerboseContext = createContext(false)

export const useVerbose = (): boolean => useContext(VerboseContext)

/** Renders its children only in verbose mode. */
export function Hint({ children }: { children: ReactNode }): React.JSX.Element | null {
  return useVerbose() ? <>{children}</> : null
}

/** A placeholder that is shown only in verbose mode, or a short one otherwise. */
export function usePlaceholder(): (text: string, short?: string) => string | undefined {
  const verbose = useVerbose()
  return (text, short) => (verbose ? text : short)
}
