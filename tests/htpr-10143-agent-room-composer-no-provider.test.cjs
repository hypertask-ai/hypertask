const assert = require("node:assert/strict");
const test = require("node:test");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");

const noop = () => {};

const roomComposer = () => ({
  showScope: true,
  value: "",
  inputRef: React.createRef(),
  editorRef: React.createRef(),
  useTiptapEditor: true,
  onChange: noop,
  onKeyDown: noop,
  placeholder: "Message Product Bot and the room",
  ariaLabel: "Message board agent room",
  isRecording: false,
  isProcessing: false,
  onRecordingChange: noop,
  onProcessingChange: noop,
  onDictation: noop,
  dictationDisabled: false,
  projectId: 15,
  sendDisabled: true,
  queueMode: false,
  onSend: noop,
});

function containerModule() {
  const chatContext = loader()("src/lib/contexts/Multipages/AI_Agent/chatContext.ts");
  const load = loader({
    "next/navigation": { usePathname: () => "/agents/chat" },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/flags/keys": {},
    "@/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context": chatContext,
    "@/store": {
      aiChatExplicitOpenAtAtom: { key: "explicitOpen" },
      recentChatBoardIdsAtom: { key: "recentChatBoardIds" },
      currentUserAtom: {},
      currentProjectAtom: {},
      inViewObjectAtom: {},
    },
    "@/lib/state": {
      useRecoilState: (atom) => [atom?.key === "recentChatBoardIds" ? [] : null, noop],
      useRecoilValue: () => ({}),
    },
    "@/hooks/MultiPages/AIChat/useDockedChatScope": { useDockedChatScope: () => [null, noop] },
    "@/hooks/MultiPages/useGetAllTeamsMinimal": { useGetAllTeamsMinimal: () => ({ data: [] }) },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/lib/configs/aiTaskWriter.config": {
      aiTaskWriterConfig: {
        shortcutsAndTooltips: { ai_chat: { add_context_button: {}, cancel_stream_button: {} } },
      },
    },
    "@/lib/controlledComposerEditor": {
      ControlledComposerEditor: ({ ariaLabel, editorRef }) =>
        React.createElement("textarea", { "aria-label": ariaLabel, ref: editorRef }),
    },
    "@tiptap/react": { EditorContent: () => null, useEditorState: () => true },
    "../RTE/Components/AudioButton": { default: () => null },
    "../Global/ModelSelectorDropdown": { default: () => null },
    "../Common/Tooltip": { default: () => null },
    "../Common/AttachmentsUpload/ImageGalleryView": { default: () => null },
    "@/components/Modals/OptionPicker": { default: () => null },
    "@/components/Common/QueuedMessagesStrip": { QueuedMessagesStrip: () => null },
    "./AttachmentButton": { AttachmentButton: () => null },
    "./SendMessageButton": { SendMessageButton: () => null },
    "./ChatScopeChip": {
      ChatScopeChip: ({ label }) => React.createElement("button", { type: "button", "data-scope": label }, label),
    },
    "./AiComposerTextarea": { AiComposerTextarea: () => null },
  });
  return load("src/components/AI_CHAT/AI_Tiptap_Container.tsx");
}

test("HTPR-10143 the board room composer renders with no ChatProvider mounted", () => {
  const view = mount();
  try {
    const { AI_Tiptap_Container } = containerModule();
    view.render(React.createElement(AI_Tiptap_Container, { controlledComposer: roomComposer() }));
    assert.match(view.container.innerHTML, /aria-label="Message board agent room"/);
  } finally {
    view.close();
  }
});

test("HTPR-10143 the shared composer still refuses to render outside a ChatProvider", () => {
  const view = mount();
  try {
    const { AI_Tiptap_Container } = containerModule();
    assert.throws(
      () => view.render(React.createElement(AI_Tiptap_Container)),
      /useAiChatContext must be used within a ChatProvider/,
    );
  } finally {
    view.close();
  }
});
