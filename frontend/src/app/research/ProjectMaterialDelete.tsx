import { useRef, type ReactNode, type RefObject } from 'react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
} from '../../ui'
import '../../ui/materials-pilot.css'

/** Only the selected project's material list uses the shared confirmation. */
export default function ProjectMaterialDelete({ filename, busy, fallbackFocus, onConfirm, children }: {
  filename: string
  children: ReactNode
  busy: boolean
  fallbackFocus: RefObject<HTMLHeadingElement | null>
  onConfirm: (trigger: HTMLButtonElement | null) => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`删除文件 ${filename}`}
          aria-disabled={busy || undefined}
          title="删除文件"
          onClick={(event) => { if (busy) event.preventDefault() }}
        >
          {children}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent aria-modal="true" className="qx-materials-delete-dialog" onCloseAutoFocus={(event) => {
        event.preventDefault()
        if (trigger.current?.isConnected) trigger.current.focus()
        else if (document.activeElement === document.body) fallbackFocus.current?.focus()
      }}>
        <AlertDialogTitle>确定删除“{filename}”？</AlertDialogTitle>
        <AlertDialogDescription>删除后，Agent 将不能再检索或引用它。</AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { if (!busy) onConfirm(trigger.current) }}>
            删除材料
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
