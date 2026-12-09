import Tooltip from "@/components/Common/Tooltip";
import { Archive } from "lucide-react";

interface ArchiveTaskNotificationProps {
    navigateToNextTask: (archiveNotification?: boolean, navigate?: boolean) => string | undefined
  }


const ArchiveTaskNotification:React.FC<ArchiveTaskNotificationProps> = (
  {...props}
)=>{
    return (
        <>
            <div>

                <button
                    type="button"
                    aria-label="Remove notification"
                    className="hidden relative group min-h-6 min-w-6 -m-0.5 items-center justify-center sm:flex"
                    onClick={()=>props.navigateToNextTask(true,true)} 

                >
                    <Tooltip
                        left={-180}
                        bottom={-45}
                        text="Remove notification"
                        keyCombination={["E"]}
                    />
                    <Archive
                      size={20}
                      strokeWidth={1.75}
                      fill="none"
                      className="keep-stroke task-option-icon text-[#696b6e] hover:text-[#95999e] transition-colors duration-75"
                    />
                </button>
            </div>
        </>
    )
}

export default ArchiveTaskNotification
