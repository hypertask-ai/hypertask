import { ModalContainerCustom } from '@/components/Common/CommonModalComponents';
import React, { useContext } from 'react'
import type { CSSProperties } from 'react'
import styles from '@/styles/linksModal.module.scss'
import { useRecoilState } from '@/lib/state';
import { currentProjectAtom } from '@/store';
import { CreateTaskModalProvider } from '@/lib/contexts/Multipages/CreateTaskGloballyContexts/useContextCreateTaskModal';
import CreateTaskModalBody from './CreateTaskModalBody';
import { CreateTaskInfoColumnProvider } from '@/lib/contexts/Multipages/CreateTaskGloballyContexts/useContextCreateTaskGloballyInfoColumn';
import { MobileViewContext } from '@/lib/contexts/mobileContext';
import { useMobileVisualViewport } from '@/hooks/General/useMobileVisualViewport';
import { phoneNewTaskShortSheet, phoneNewTaskViewportOffsets } from '@/lib/phoneNewTaskSheet';
import { cn } from '@/utils/undoActions/helperFuncs';

interface IProps {
    shouldShow: boolean;
    closeCallback: () => void
}
const CreateTaskGlobally: React.FC<IProps> = ({ shouldShow, closeCallback }) => {
    const [_currentProject, _] = useRecoilState(currentProjectAtom)
    const isMobile = useContext(MobileViewContext)
    const phoneLayout = Boolean(isMobile)
    const viewport = useMobileVisualViewport(Boolean(isMobile))
    const { top, keyboard, keyboardOpen } = phoneNewTaskViewportOffsets(viewport)
    const shortSheet = phoneNewTaskShortSheet(viewport)
    if (!shouldShow) return (<></>)
    return (
        <ModalContainerCustom
            id="createTaskModal"
            fullScreen={true}
            isOpen={shouldShow}
            keyboard={false}
            onOpened={() => { }}
            key={`create-task-modal-container-for-project:${_currentProject?.id}`}
            toggle={closeCallback}
            className={cn(
                styles.links_modal,
                "relative",
            )}
            data-phone-new-task-sheet={Boolean(isMobile) ? "on" : undefined}
            data-phone-new-task-keyboard={Boolean(isMobile) && keyboardOpen ? "on" : undefined}
            data-phone-new-task-short={phoneLayout && shortSheet ? "on" : undefined}
            data-phone-sheet-editor-card={phoneLayout ? "on" : undefined}
            style={phoneLayout ? { "--phone-new-task-viewport-top": top, "--phone-new-task-keyboard": keyboard } as CSSProperties : undefined}
        >
            <CreateTaskInfoColumnProvider>
                <CreateTaskModalProvider>
                    
                    <CreateTaskModalBody/>
                </CreateTaskModalProvider>
            </CreateTaskInfoColumnProvider>
        </ModalContainerCustom>
    )
}

export default CreateTaskGlobally

