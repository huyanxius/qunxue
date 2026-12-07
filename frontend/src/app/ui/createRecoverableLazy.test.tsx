import { Suspense } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { RecoveryBoundary } from '../../ui/RecoveryBoundary'
import { createRecoverableLazy } from './createRecoverableLazy'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('renders the owning surface when its module is unavailable', async () => {
  const load = vi.fn(async (): Promise<{ default: ({ storage }: { storage: string }) => React.JSX.Element }> => {
    throw new TypeError('synthetic unavailable route module')
  })
  const Entry = createRecoverableLazy(load, ({ storage }) => <h1>Recover {storage}</h1>)
  render(<Suspense fallback={<p>Loading</p>}><Entry storage="materials" /></Suspense>)
  expect(await screen.findByRole('heading', { name: 'Recover materials' })).toBeVisible()
  expect(load).toHaveBeenCalledTimes(1)
})

it('leaves mistakes in a loaded view to the render boundary', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const Entry = createRecoverableLazy(
    async () => ({ default: function BrokenRender() { throw new Error('synthetic render defect') } }),
    () => <h1>Module unavailable</h1>,
  )
  render(<RecoveryBoundary renderFallback={() => <h1>Render recovery</h1>}>
    <Suspense fallback={<p>Loading</p>}><Entry /></Suspense>
  </RecoveryBoundary>)
  expect(await screen.findByRole('heading', { name: 'Render recovery' })).toBeVisible()
  expect(screen.queryByRole('heading', { name: 'Module unavailable' })).not.toBeInTheDocument()
})
