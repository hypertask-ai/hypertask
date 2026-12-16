import Tooltip from "@/components/Common/Tooltip";
import dynamic from "next/dynamic";
import { ArrowUpDown } from "lucide-react";
import { IProject } from "@/models/model";
import { getActiveSortingModeFromProject, getActiveSortingStackFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import React, { useEffect, useState } from "react";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9936_DEFER_STARTUP_BANNERS_MODALS_FLAG } from "@/lib/flags/definitions/htpr-9936-defer-startup-banners-modals";
import HeaderIconWrapper from "./HeaderIconWrapper";

const loadBoardPriorityMode = () => import("@/components/Modals/Kanban/BoardPriorityMode");
const BoardPriorityMode = dynamic(loadBoardPriorityMode, { ssr: false });

const PriorityHeaderKanban = ({_currentProject}:{_currentProject:IProject})=>{
    const {showKanbanSortModal, toggleBoardSortingHandler} = useSortModal()
    const deferClosedModals = useFlag(HTPR_9936_DEFER_STARTUP_BANNERS_MODALS_FLAG)
    useEffect(() => {
      if (deferClosedModals) return
      void loadBoardPriorityMode()
    }, [deferClosedModals])
    const sortingView = getActiveSortingModeFromProject(_currentProject)
    const stackCount = getActiveSortingStackFromProject(_currentProject).length
    return (
      <>
      <HeaderIconWrapper
        label="Show sorting levels"
        className={sortingView !== "Manual" ? "board-header-icon-active" : undefined}
        onClick={()=>toggleBoardSortingHandler()}
      >
        <ArrowUpDown
          size={16}
          strokeWidth={1.75}
          fill="none"
          className={sortingView !== "Manual" ? "text-[#51A4F1]" : "group-hover:text-header-hover-text"}
        />
        {stackCount > 0 && (
          <span className="text-micro text-[#51A4F1]">{stackCount + 1}</span>
        )}
        <Tooltip 
          left={-10}
          bottom={-40}
          text='Show sorting levels'
          keyCombination={["SHIFT","S"]}
          />
      </HeaderIconWrapper>
        {showKanbanSortModal&& <BoardPriorityMode closeHandler={toggleBoardSortingHandler}/>}
  
      </>
    )
  }
  const useSortModal = ()=>{
    const [showKanbanSortModal, setShowKanbanSortModal] = useState<boolean>(false);
  
  
    const toggleBoardSortingHandler = async(refresh?:boolean)=>{
      if (refresh) {
      }
      setShowKanbanSortModal((prev)=>!prev)
    }
  
    return {showKanbanSortModal, toggleBoardSortingHandler}
  }
  

export default PriorityHeaderKanban
