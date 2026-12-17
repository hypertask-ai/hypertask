'use client'
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { useRecoilValue } from '@/lib/state'
import { IProject } from '@/models/model'
import useKanbanViews from '@/hooks/Homepage/Views/useKanbanViews'
import useRenderedViews from '@/hooks/Homepage/Views/useRenderedViews'
import useViewOrderActions from '@/hooks/Homepage/Views/useViewOrderActions'
import { activeBuiltinViewsAtom, boardViewsOverflowHiddenAtom } from '@/store'
import { useFlag } from '@/hooks/useFlag'
import { HTPR_10399_BOARD_VIEWS_WRAP_TOGGLE_FLAG } from '@/lib/flags/definitions/htpr-10399-board-views-wrap-toggle'
import { HTPR_9936_DEFER_STARTUP_BANNERS_MODALS_FLAG } from '@/lib/flags/definitions/htpr-9936-defer-startup-banners-modals'
import { MobileViewContext } from '@/lib/contexts/mobileContext'
import { cn } from '@/utils/undoActions/helperFuncs'
import { Settings2, ChevronLeft, ChevronRight, House, Lock } from "lucide-react";
import { ViewVisibility } from "@prisma/client";

import Tooltip from '@/components/Common/Tooltip'
import { useKanbanModalStatesContext } from '@/lib/contexts/Kanban/KanbanContainer/KanbanModalContext'
import { getActiveBoardViewId, isBuiltinView } from '@/lib/constants/builtinViews'

const loadManageViews = () => import('@/components/Modals/ViewModals/ManageViewsModals')
const loadViewsForBoard = () => import('@/components/Modals/ViewModals/ViewsForBoardModal')
const ManageViews = dynamic(loadManageViews, { ssr: false })
const ViewsForBoard = dynamic(loadViewsForBoard, { ssr: false })

interface IProps {
  project: IProject
  forceShow?: boolean
  appShellRail?: boolean
}

const SCROLL_STEP_PX = 160

const ViewTabsBar: React.FC<IProps> = ({ project, forceShow = false, appShellRail = false }) => {
  const isMbl = useContext(MobileViewContext)
  const wrapToggleEnabled = useFlag(HTPR_10399_BOARD_VIEWS_WRAP_TOGGLE_FLAG)
  const deferClosedModals = useFlag(HTPR_9936_DEFER_STARTUP_BANNERS_MODALS_FLAG)
  const overflowHidden = useRecoilValue(boardViewsOverflowHiddenAtom)
  const wrapsRail = appShellRail && wrapToggleEnabled && !overflowHidden
  const activeBuiltinViews = useRecoilValue(activeBuiltinViewsAtom)
  const { saveMyViewOrder } = useViewOrderActions(project.id)
  const { showManageViewsModal, toggleManageViewsModal, showViewsModal, toggleViewsModal } = useKanbanModalStatesContext()
  const { switchViewHandler } = useKanbanViews(project)
  const { renderedViews, orderedViews, viewTaskCounts } = useRenderedViews(project)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const activePillRef = useRef<HTMLButtonElement>(null)
  const [canScrollLeft, setCanScrollLeft] = useState(false)
  const [canScrollRight, setCanScrollRight] = useState(false)
  const [draggingViewId, setDraggingViewId] = useState<string | null>(null)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)

  const defaultViewId = project.project_view?.default_view_id
  const activeViewId = getActiveBoardViewId(project, activeBuiltinViews)

  const moveView = useCallback((sourceId: string, targetId: string) => {
    if (sourceId === targetId || targetId === defaultViewId || sourceId === defaultViewId) return

    const order = orderedViews.map((view) => view.id)
    const sourceIndex = order.indexOf(sourceId)
    const targetIndex = order.indexOf(targetId)
    if (sourceIndex === -1 || targetIndex === -1) return

    const [moved] = order.splice(sourceIndex, 1)
    order.splice(targetIndex, 0, moved)
    void saveMyViewOrder(order)
  }, [defaultViewId, orderedViews, saveMyViewOrder])

  useEffect(() => {
    if (deferClosedModals) return
    void loadManageViews()
    void loadViewsForBoard()
  }, [deferClosedModals])

  useEffect(() => {
    const el = scrollerRef.current
    if (!el || isMbl || wrapsRail) return
    const updateScrollState = () => {
      setCanScrollLeft(el.scrollLeft > 1)
      setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
    }
    updateScrollState()
    el.addEventListener('scroll', updateScrollState)
    const resizeObserver = new ResizeObserver(updateScrollState)
    resizeObserver.observe(el)
    return () => {
      el.removeEventListener('scroll', updateScrollState)
      resizeObserver.disconnect()
    }
  }, [wrapsRail, isMbl, renderedViews])

  useEffect(() => {
    if (wrapsRail) return
    const scroller = scrollerRef.current
    const pill = activePillRef.current
    if (!scroller || !pill) return
    const centred = pill.offsetLeft - (scroller.clientWidth - pill.clientWidth) / 2
    scroller.scrollTo({ left: Math.max(0, centred), behavior: 'auto' })
  }, [activeViewId, wrapsRail, renderedViews.length])

  if (renderedViews.length < 2 && !forceShow) return null

  const scrollBy = (delta: number) => scrollerRef.current?.scrollBy({ left: delta, behavior: 'smooth' })

  return (
    <div className={appShellRail
      ? 'pills-row relative flex w-full min-w-0 items-start'
      : 'pills-row relative w-[97%] mx-auto'}>
            {!wrapsRail && canScrollLeft && (
              <button
                type="button"
                aria-label="Scroll view tabs left"
                onClick={() => scrollBy(-SCROLL_STEP_PX)}
                className="absolute left-0 top-0 bottom-0 z-10 flex items-center px-1 bg-gradient-to-r from-pageBackground via-pageBackground/90 to-transparent"
              >
                <ChevronLeft size={14} className="text-header-text"  strokeWidth={1.75}/>
              </button>
            )}
            <div
              ref={scrollerRef}
              id="view-tabs-bar"
              className={appShellRail
                ? wrapToggleEnabled && !overflowHidden
                  ? 'flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-2'
                  : 'flex min-h-[36px] min-w-0 flex-1 flex-nowrap items-center overflow-x-auto scrollbar-none gap-x-6 gap-y-2'
                : 'flex items-center gap-1 overflow-x-auto scrollbar-none'}
            >
              {renderedViews.map((view, index) => {
                const isDefault = view.id === defaultViewId
                const isActive = view.id === activeViewId
                const label = isDefault ? project.title : view.title
                const count = viewTaskCounts.get(view.id) ?? 0
                const canDrag = !isMbl && !isDefault
                return (
                      <button
                        key={view.id}
                        ref={isActive ? activePillRef : undefined}
                        type="button"
                        title={label}
                        draggable={canDrag}
                        onDragStart={(event) => {
                          setDraggingViewId(view.id)
                          event.dataTransfer.effectAllowed = 'move'
                          event.dataTransfer.setData('text/plain', view.id)
                        }}
                        onDragOver={(event) => {
                          if (isDefault || !draggingViewId || draggingViewId === view.id) return
                          event.preventDefault()
                          event.dataTransfer.dropEffect = 'move'
                          setDropTargetId(view.id)
                        }}
                        onDragLeave={() => setDropTargetId((current) => current === view.id ? null : current)}
                        onDrop={(event) => {
                          event.preventDefault()
                          const sourceId = draggingViewId ?? event.dataTransfer.getData('text/plain')
                          setDraggingViewId(null)
                          setDropTargetId(null)
                          if (sourceId) moveView(sourceId, view.id)
                        }}
                        onDragEnd={() => {
                          setDraggingViewId(null)
                          setDropTargetId(null)
                        }}
                        onClick={() => {
                          if (!isActive) switchViewHandler(view)
                        }}
                        className={cn(
                          draggingViewId === view.id && 'opacity-40',
                          dropTargetId === view.id && 'bg-hover-active rounded-sm',
                          appShellRail
                          ? cn(
                              cn('!cursor-default relative group flex h-8 max-w-full min-w-0 items-center justify-start gap-1 whitespace-nowrap text-content transition-opacity pr-0 shrink-0'),
                              isActive
                                ? 'text-white-black'
                                : 'text-text-light-gray opacity-90 hover:opacity-100'
                            )
                          : cn(
                              'flex items-center gap-1 whitespace-nowrap text-dense leading-none px-3 py-[7px] rounded-md transition-colors !cursor-default',
                              isActive
                                ? 'bg-containerBackground text-white-black font-semibold'
                                : 'text-header-text hover:bg-hover-active font-medium'
                            ))}
                      >
                        {appShellRail ? (
                          <div className="flex min-w-0 max-w-full items-baseline gap-1">
                            {isDefault && (
                              <House
                                size={13}
                                strokeWidth={1.75}
                                className="shrink-0 self-center"
                              />
                            )}
                            <span className={cn('footer_tags min-w-0 max-w-[min(18rem,calc(100vw-8rem))] truncate', isActive && '!font-semibold')}>
                              {label}
                            </span>
                            <p className="font-normal footer_tags text-micro tabular-nums text-[var(--color-view-caption)]">
                              {count}
                            </p>
                            {!isBuiltinView(view) && view.visibility === ViewVisibility.Private && (
                              <Lock size={11} strokeWidth={1.75} className="self-center text-text-light-gray" />
                            )}
                            {!isMbl && index === renderedViews.length - 1 && (
                              <span
                                role="button"
                                tabIndex={0}
                                aria-label="Manage views"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  toggleManageViewsModal()
                                }}
                                className="group relative flex shrink-0 items-center justify-center self-center px-1 text-text-light-gray pills-gear"
                              >
                                <Settings2 size={14} strokeWidth={1.75} />
                                <Tooltip text="Manage views" left={-35} bottom={-34} keyCombination={[]} />
                              </span>
                            )}
                          </div>
                        ) : (
                          <>
                            {isDefault && <House size={12}  strokeWidth={1.75}/>}
                            {label}
                          </>
                        )}
                      </button>
                )
              })}
            </div>
            {appShellRail && showManageViewsModal && <ManageViews toggle={toggleManageViewsModal} />}
            {appShellRail && showViewsModal && <ViewsForBoard toggle={toggleViewsModal} project={project} />}
            {!wrapsRail && canScrollRight && (
              <button
                type="button"
                aria-label="Scroll view tabs right"
                onClick={() => scrollBy(SCROLL_STEP_PX)}
                className="absolute right-0 top-0 bottom-0 z-10 flex items-center px-1 bg-gradient-to-l from-pageBackground via-pageBackground/90 to-transparent"
              >
                <ChevronRight size={14} className="text-header-text"  strokeWidth={1.75}/>
              </button>
            )}
    </div>
  )
}

export default ViewTabsBar
