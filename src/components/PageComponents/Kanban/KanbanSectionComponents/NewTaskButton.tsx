import Tooltip from '@/components/Common/Tooltip';
import { TDefaultEditFocus, TSectionPayload } from '@/models/CreateTaskModalModels/model';
import React, { useState } from 'react'
import { DroppableStateSnapshot } from '@hello-pangea/dnd';
import { Plus } from "lucide-react";

type TButtonPosition = "top"|"bottom";
interface INewTaskButton{
    buttonPosition:TButtonPosition
    createTaskAt: (
        position: TButtonPosition,
        sectionPayload?: TSectionPayload,
        defaultEditFocus?: TDefaultEditFocus,
        useQuickEntry?: boolean,
    ) => void;
    snapshot?: DroppableStateSnapshot;
    sectionPayload:TSectionPayload
}

const NewTaskButton:React.FC<INewTaskButton> = ({buttonPosition, createTaskAt, snapshot, sectionPayload}) => {
    
    if (buttonPosition == "top"){
        const  left= -160;
        const bottom = -15
        return(
            <div     
                onClick={()=>createTaskAt("top", sectionPayload, undefined, true)}
                className="
                group create-new-task-button
                scale-100  relative group-hover/main:scale-100 cursor-pointer">
                <TooltipAndIcon text='Create task at top' keyCombination={["N"]} left={left} bottom={bottom}/>
            </div>
        )
    }

    else if (buttonPosition ==="bottom" && !snapshot?.isDraggingOver){
        return (
            <div 
            onClick={()=>createTaskAt("bottom", sectionPayload, undefined, true)}
            className="
                group
                scale-100 sm:scale-0 hover:bg-hover-active cursor-pointer
                group-hover/main:scale-100 w-full mt-[16px] py-2
                rounded flex justify-center"
                >
                <TooltipAndIcon text='Create task' keyCombination={["N"]} left={20} bottom={-40} size={14} className='text-text-light-gray'/>
            </div>
        )
    }
    else return(<></>)
}

const TooltipAndIcon = (
    {
        text, keyCombination, left, bottom, size = 10, className = 'text-white-black'
    }:{
        text:string,keyCombination:string[], left:number, bottom:number, size?:number, className?:string
    })=>{
    return (
        <>
        <Plus
            size={size}
            className={`sm:mx-0 xs:mx-2 ${className} ${'keep-stroke'}`}
            strokeWidth={2}
            absoluteStrokeWidth={true}
            shapeRendering={'crispEdges'}
        />
             <Tooltip
                    left={left}
                    bottom={bottom}
                    text={text}
                    keyCombination={keyCombination}
                    shouldReAdjustToViewport={false}
                />
        </>

    )
}

export default NewTaskButton
