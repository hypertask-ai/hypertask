"use client";

import { useAiChatOpenPreferences } from "@/hooks/General/useAiChatOpenPreferences";
import UserPreferenceSidebar from "@/components/sidebars/RightSidebar/UserPreference";
import { useRecoilState } from "@/lib/state";
import { keepAiChatClosedAtom, openAiChatByDefaultAtom } from "@/store";
import SettingsCard from "./SettingsCard";
import SettingsScrollPicker from "./SettingsScrollPicker";
import SettingsSectionShell from "./SettingsSectionShell";
import SettingsToggle from "./SettingsToggle";

const TaskPageSection = () => {
  const { values, setPreference } = useAiChatOpenPreferences();
  const [openAiChatByDefault, setOpenAiChatByDefault] = useRecoilState(
    openAiChatByDefaultAtom
  );

  const [keepAiChatClosed, setKeepAiChatClosed] = useRecoilState(keepAiChatClosedAtom);

  return (
    <SettingsSectionShell title="Task page">
      <SettingsCard title="Task Page">
        <UserPreferenceSidebar ToggleComponent={SettingsToggle} />
        {(
          <>
            {false}
            {false}
            {false}
          </>
        )}
        <SettingsScrollPicker />
      </SettingsCard>
    </SettingsSectionShell>
  );
};

export default TaskPageSection;
