import { useEffect, type ReactNode } from 'react'
import { NativeModal } from '../../ui/NativeModal'
import './settings-modal.css'

export function SettingsModal({ children, onClose, label = '账户设置' }: { children: ReactNode; onClose: () => void; label?: string }) {
  useEffect(() => {
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = overflow }
  }, [])

  return (
    <NativeModal className="settings-modal" aria-label={label} onDismiss={onClose}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const rect = event.currentTarget.getBoundingClientRect()
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose()
      }}>
      <button type="button" className="settings-modal__close" aria-label={`关闭${label}`} onClick={onClose}>×</button>
      {children}
    </NativeModal>
  )
}
