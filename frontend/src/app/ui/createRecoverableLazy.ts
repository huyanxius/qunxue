import { lazy, type ComponentType } from 'react'

/** Treat an unavailable module separately from a render failure in a loaded view.
 * The module rejection may be cached in the current tab; each surface owns its
 * recovery action rather than retrying the same promise inside React.
 */
export function createRecoverableLazy<Props extends object>(
  load: () => Promise<{ default: ComponentType<Props> }>,
  Unavailable: ComponentType<NoInfer<Props>>,
) {
  return lazy(() => load().then(
    (module) => module,
    () => ({ default: Unavailable }),
  ))
}
