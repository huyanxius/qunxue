import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppLocaleProvider } from '../i18n/AppLocaleProvider'
import { ProjectActionsMenu } from './ProjectActionsMenu'

afterEach(cleanup)

it('requires confirmation and keeps the project when deletion fails', async () => {
  const onDelete = vi.fn().mockRejectedValueOnce(new Error('项目删除失败')).mockResolvedValueOnce(undefined)
  render(<AppLocaleProvider><ProjectActionsMenu taskId="project-a" title="社区研究" onDelete={onDelete} /></AppLocaleProvider>)
  fireEvent.click(screen.getByRole('button', { name: '社区研究的项目操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '删除项目' }))
  expect(onDelete).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog')).toHaveTextContent('所属对话会保留为独立对话')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '社区研究的项目操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '删除项目' }))
  fireEvent.click(screen.getByRole('button', { name: '确认删除项目' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('项目删除失败')
  expect(onDelete).toHaveBeenCalledWith('project-a')
  fireEvent.click(screen.getByRole('button', { name: '确认删除项目' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('measures the confirmation at its own width and restores focus to the action', () => {
  // A transitioning box can report its old width until the next frame. A fresh
  // element instead reports the width of the mode it was created for.
  const firstWidths = new WeakMap<HTMLElement, number>()
  const measureWidth = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function(this: HTMLElement) {
    const width = firstWidths.get(this) ?? (this.classList.contains('is-delete') ? 244 : 148)
    firstWidths.set(this, width)
    return width
  })
  vi.stubGlobal('innerWidth', 390)
  try {
    const onDelete = vi.fn()
    render(<AppLocaleProvider><ProjectActionsMenu taskId="project-a" title="社区研究" onDelete={onDelete} /></AppLocaleProvider>)
    const action = screen.getByRole('button', { name: '社区研究的项目操作' })
    vi.spyOn(action, 'getBoundingClientRect').mockReturnValue(new DOMRect(288, 400, 44, 44))
    fireEvent.click(action)
    const item = screen.getByRole('menuitem', { name: '删除项目' })
    expect(item).toHaveFocus()
    expect(item.closest('.agent-conversation-history__popover')).toHaveStyle({ left: '234px' })
    fireEvent.click(item)
    const dialog = screen.getByRole('dialog')
    expect(dialog.closest('.agent-conversation-history__popover')).toHaveStyle({ left: '138px' })
    expect(screen.getByRole('button', { name: '取消' })).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dialog).not.toBeInTheDocument()
    expect(action).toHaveFocus()
    expect(onDelete).not.toHaveBeenCalled()
  } finally {
    measureWidth.mockRestore()
    vi.unstubAllGlobals()
  }
})
