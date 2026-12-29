"use client"

import Tooltip from "@/components/Common/Tooltip";
import { tasksPlayListAtom } from "@/store";
import { useMemo } from "react";
import { ChevronUp, ChevronDown } from "lucide-react";
import { useRecoilState } from "@/lib/state";
import { getTaskPlaylistBounds, type TaskPlaylistItem } from "@/lib/taskDetailSwipe";
import type { ITasksPlaylist } from "@/models/model";

const NAV_CONTROL_CLASS =
    "group relative grid h-6 w-6 place-items-center text-text-light-gray transition-colors hover:text-white-black disabled:cursor-default disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-container-outline";

const TaskMovement =(
    {
        
        navigateToNextTask,
        navigateToPreviousTask,
        currentItemInTasksPlaylist
    }:{
        navigateToNextTask:(archiveNotification?: boolean, navigate?: boolean) => void,
        navigateToPreviousTask:(isUndoClicked:boolean, checkIfUndo: boolean) => void;
        currentItemInTasksPlaylist: {
            projectId: number;
            uniqueIndex: any;
        }
    }
)=>{
    const [tasksPlayList] = useRecoilState(tasksPlayListAtom);
    
    const { currentIndex: indexOf, previousDisabled, nextDisabled } = useMemo(
        () => getTaskPlaylistBounds(tasksPlayList as (ITasksPlaylist & TaskPlaylistItem)[] | null, currentItemInTasksPlaylist as TaskPlaylistItem),
        [currentItemInTasksPlaylist, tasksPlayList]
    );

    return (
        <div className="flex items-center gap-2" data-task-detail-navigation="true">
            <button
                type="button"
                aria-label="Previous ticket"
                disabled={previousDisabled}
                onClick={() => navigateToPreviousTask(false, false)}
                className={NAV_CONTROL_CLASS}
                >
                <ChevronUp size={18} strokeWidth={1.75} aria-hidden="true" />
                <Tooltip
                    left={0}
                    bottom={-53}
                    text='Navigate to previous task'
                    keyCombination={["K"]}
                    />
            </button>

            <button
                type="button"
                aria-label="Next ticket"
                disabled={nextDisabled}
                onClick={() => navigateToNextTask(false, true)}
                className={NAV_CONTROL_CLASS}
                >
                <ChevronDown size={18} strokeWidth={1.75} aria-hidden="true" />
                <Tooltip
                    left={0}
                    bottom={-53}
                    text='Navigate to next task'
                    keyCombination={["J"]}
                    />
            </button>

            {
                tasksPlayList && indexOf !== undefined && indexOf > -1 && tasksPlayList.length > 0 &&
                    <span className="text-meta text-white-black">
                        {indexOf+1} / {tasksPlayList?.length??0}
                    </span>
            }
        </div>
    )
}

export default TaskMovement
