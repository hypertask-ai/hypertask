export function mobileSearchPickerBounds(viewportTop: number, viewportHeight: number, inputBottom: number, dockTop?: number) {
  const bottom = Math.min(viewportTop + viewportHeight, dockTop ?? Infinity)
  const summaryTop = Math.max(viewportTop, bottom - 44)
  const top = Math.max(viewportTop, Math.min(inputBottom + 16, summaryTop - 44))
  return { top, height: Math.max(0, summaryTop - top), summaryTop }
}

export function mobileSearchPickerStyle(bounds: { top: number; left: number; width: number; height: number }) {
  return {
    position: 'fixed' as const, top: bounds.top, left: bounds.left, width: bounds.width, height: bounds.height,
    marginTop: 0, overflowY: 'auto' as const, overflowX: 'hidden' as const, overscrollBehavior: 'contain' as const, zIndex: 301,
  }
}

export function watchMobileDockHeight(root: HTMLElement, onChange: () => void) {
  const Observer = root.ownerDocument.defaultView?.MutationObserver
  if (!Observer) return () => {}
  let height = root.style.getPropertyValue('--mobile-dock-h')
  const observer = new Observer(() => {
    const next = root.style.getPropertyValue('--mobile-dock-h')
    if (next === height) return
    height = next
    onChange()
  })
  observer.observe(root, { attributes: true, attributeFilter: ['style'] })
  return () => observer.disconnect()
}

export function isMobileSearchSubmit(inputType: string, composing: boolean) {
  return !composing && (inputType === 'insertLineBreak' || inputType === 'insertParagraph')
}
