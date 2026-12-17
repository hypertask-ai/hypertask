import dynamic from "next/dynamic"
import useKanbanViews from "@/hooks/Homepage/Views/useKanbanViews"
import { IProject } from "@/models/model"
import { RotateCcw, Save } from "lucide-react";


import React, { useEffect } from "react"
import Tooltip from "@/components/Common/Tooltip";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9936_DEFER_STARTUP_BANNERS_MODALS_FLAG } from "@/lib/flags/definitions/htpr-9936-defer-startup-banners-modals";
import { useKanbanModalStatesContext } from "@/lib/contexts/Kanban/KanbanContainer/KanbanModalContext";
import HeaderDivider from "./HeaderDivider";

const loadSaveViewModal = () => import("@/components/Modals/ViewModals/SaveViewModal")
const SaveViewModal = dynamic(loadSaveViewModal, { ssr: false })

type ControlledProps = {
  dirty: boolean;
  busy: boolean;
  onReset: () => void;
  onSaveClick: () => void;
  variant: "shell";
};
type BoardProps = { project: IProject; variant?: "legacy" | "shell" };

export const SaveView = (props: BoardProps | ControlledProps) => {
  if ("dirty" in props) {
    return <ShellSaveView {...props} />;
  }
  return <BoardSaveView {...props} />;
};

const ShellSaveView = ({ dirty: isDirty, busy, onReset, onSaveClick }: ControlledProps) => {
  const saveButton = (
  <button
    type="button"
    tabIndex={isDirty ? 0 : -1}
    disabled={busy}
    onClick={onSaveClick}
    className="h-8 rounded-[4px] bg-shadcn-primary px-2 text-primary-foreground transition-colors hover:opacity-90"
  >
    Save view
  </button>
  );
  const resetButton = (
  <button
    type="button"
    tabIndex={isDirty ? 0 : -1}
    disabled={busy}
    onClick={onReset}
    className="h-8 rounded-[4px] px-2 text-text-light-gray transition-colors hover:bg-hover-active hover:text-white-black"
  >
    Reset
  </button>
  );
  return (
  <div
    aria-hidden={!isDirty}
    className={`flex h-8 shrink-0 items-center gap-2 overflow-hidden whitespace-nowrap text-content font-medium transition-all duration-150 ${
      isDirty
        ? "max-w-[144px] translate-x-0 opacity-100"
        : "pointer-events-none max-w-0 translate-x-2 opacity-0"
    }`}
  >
    {resetButton}
    {saveButton}
  </div>
  );
};

const BoardSaveView = ({
  project,
  variant = "legacy",
}: {
  project: IProject;
  variant?: "legacy" | "shell";
}) => {

  const { resetView } = useKanbanViews(project)
  
  const {toggleSaveViewsModal, showSaveModal} = useKanbanModalStatesContext()
  const deferClosedModals = useFlag(HTPR_9936_DEFER_STARTUP_BANNERS_MODALS_FLAG)
  useEffect(() => {
    if (deferClosedModals) return
    void loadSaveViewModal()
  }, [deferClosedModals])
  const isDirty = Boolean(
    project.project_view?.user_project_views[0]?.unsavedView
  )

  if (variant === "shell") {
    return (
      <>
        <ShellSaveView dirty={isDirty} busy={false} variant="shell" onSaveClick={toggleSaveViewsModal} onReset={() => resetView("ResetCurrent")} />
        {showSaveModal && (
          <SaveViewModal toggle={toggleSaveViewsModal} project={project} />
        )}
      </>
    )
  }

  
  return (
    <>
    {
      isDirty &&
      <>
      <HeaderDivider />
      <div  className=' gap-3 flex lg:hidden  text-content items-center font-medium'>
        <button type="button" aria-label="Save view" onClick={toggleSaveViewsModal} className="group relative rounded-sm border-0 bg-transparent p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shadcn-primary" >
          <Save size={18} className="text-white-black hover:text-header-hover-text cursor-pointer"  strokeWidth={1.75}/>
          <Tooltip  
              left={-10}
              bottom={-40}
              text='Save view'
              keyCombination={[]}
              />
        </button>
        <button type="button" aria-label="Reset view" onClick={()=>resetView("ResetCurrent")} className="group relative rounded-sm border-0 bg-transparent p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shadcn-primary" >
          <RotateCcw size={18} className="text-white-black font-bold hover:text-header-hover-text cursor-pointer bold-pop-exempt"  strokeWidth={1.75}/>
          <Tooltip  
              left={-10}
              bottom={-40}
              text='Reset view'
              keyCombination={[]}
              />
        </button>
      </div>

      <div  className=' gap-3 hidden lg:flex  text-content  font-medium'>
        <button type="button" onClick={toggleSaveViewsModal} className="text-unsaved-view cursor-pointer relative group rounded-sm border-0 bg-transparent p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shadcn-primary">
          Save View
          <Tooltip
            left={-10}
            bottom={-40}
            text='Save View'
            keyCombination={['SHIFT','V']}
          />
        </button>
        <button type="button" onClick={()=>resetView("ResetCurrent")} className="cursor-pointer text-white-black hover:text-white-black rounded-sm border-0 bg-transparent p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shadcn-primary">
          Reset
        </button>
        
      </div>
      </>
    }
      {
        showSaveModal && <SaveViewModal toggle={toggleSaveViewsModal} project={project} />
      }
    </>
  )
}
