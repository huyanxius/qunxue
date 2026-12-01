import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { RecoveryBoundary } from './RecoveryBoundary'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

function TestEditor({ fail = false }: { fail?: boolean }) {
  const [text, setText] = useState('')
  if (fail) throw new Error('render failed')
  return <input aria-label="测试草稿" value={text} onChange={(event) => setText(event.target.value)} />
}

const boundary = (key: string, fail = false) => (
  <RecoveryBoundary resetKey={key} renderFallback={(retry) => <button onClick={retry}>重试</button>}>
    <TestEditor fail={fail} />
  </RecoveryBoundary>
)

it('does not reset a healthy child on a route scope change', () => {
  const { rerender } = render(boundary('one'))
  const editor = screen.getByRole('textbox', { name: '测试草稿' })
  fireEvent.change(editor, { target: { value: '保留中的草稿' } })
  rerender(boundary('two'))
  expect(screen.getByRole('textbox', { name: '测试草稿' })).toBe(editor)
  expect(editor).toHaveValue('保留中的草稿')
})

it('retries after a fault only by explicit action or changing the failed scope', () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const { rerender } = render(boundary('one', true))
  expect(screen.getByRole('button', { name: '重试' })).toBeVisible()
  rerender(boundary('one'))
  expect(screen.getByRole('button', { name: '重试' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(screen.getByRole('textbox')).toBeVisible()
  rerender(boundary('one', true))
  expect(screen.getByRole('button', { name: '重试' })).toBeVisible()
  rerender(boundary('two'))
  expect(screen.getByRole('textbox')).toBeVisible()
})

it('reports a falsy thrown value and still renders recovery', () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const onError = vi.fn()
  function Broken(): never { throw null }
  render(<RecoveryBoundary onError={onError} renderFallback={() => <p>可恢复</p>}><Broken /></RecoveryBoundary>)
  expect(screen.getByText('可恢复')).toBeVisible()
  expect(onError).toHaveBeenCalledWith(null, expect.anything())
})
