const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");
const { withPalette } = require("./helpers/compose-task-palette-fixture.cjs");

const noop = () => {};

const taskWriter = async (t, check) => {
  const micProps = [];
  const AudioButton = (props) => {
    micProps.push(props);
    return React.createElement(
      "button",
      { type: "button", "aria-label": props.ariaLabel },
      "Mic",
    );
  };
  await withPalette(
    t,
    {
      mobile: true,
      tab: "compose",
      url: "/my-tasks",
      previousBoard: "project-7",
      boards: [{ id: 7, title: "QA Sandbox" }],
      AudioButton,
    },
    async (fixture) => {
      await check(fixture, micProps);
    },
  );
};

test("phone task writer keeps the big filled mic on the right and shows Send with text", async (t) => {
  await taskWriter(t, async ({ type }, micProps) => {
    const writer = document.querySelector("[data-compose-task-writer]");
    const mic = writer.querySelector('[aria-label="Start dictation"]');
    assert.ok(mic);
    assert.equal(micProps.at(-1).mobilePresentation, "prominent");
    assert.equal(micProps.at(-1).mobilePrimaryTone, "default");
    assert.equal(micProps.at(-1).hasText, false);
    assert.equal(writer.querySelector('[aria-label="Send message"]'), null);
    const rightGroup = mic.parentElement.parentElement;
    assert.equal(rightGroup.lastElementChild, mic.parentElement);
    await type("Fix the phone writer");
    const send = writer.querySelector('[aria-label="Send message"]');
    assert.ok(send);
    assert.strictEqual(send.parentElement, rightGroup);
    assert.strictEqual(mic.parentElement.nextElementSibling, send);
    assert.equal(micProps.at(-1).hasText, false);
  });
});

const renderTitle = (title) => {
  const micProps = [];
  const MobileViewContext = React.createContext(true);
  const context = {
    currentFocusedElement: null,
    editMode: null,
    setEditMode: noop,
    formValues: { title, description: "" },
    handleChange: noop,
    appendDictationToTitle: noop,
    dictationCoordinator: undefined,
    setCurrentFocusedElement: noop,
    focusOn: noop,
    isRecording: false,
    toggleRecording: noop,
    closeHandler: noop,
    isGeneratingTitle: false,
    titleGenerationError: null,
  };
  const TaskTitleModal = loadModule(
    "src/components/Modals/CreateTaskGloballyModal/TaskTitleModal.tsx",
    {
      "@/lib/contexts/mobileContext": { MobileViewContext },
      "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
      "@/hooks/General/useAutosizeTextarea": { default: noop },
      "@/hooks/Task Detail/useSetStickyHeight": {
        default: () => ({ dynamicElementRef: React.createRef() }),
      },
      "@/hooks/MultiPages/useClickOutside": { default: noop },
      "@/lib/tours/context/TourContext": {
        useTourContext: () => ({ endTour: noop }),
      },
      "@/lib/ai/autoDescriptionSuggestion": { hasDescriptionContent: () => false },
      "@/lib/contexts/Multipages/CreateTaskGloballyContexts/useContextCreateTaskModal":
        { useContextCreateTaskModal: () => context },
      "@/components/RTE/Components/AudioButton": {
        AudioButton: (props) => {
          micProps.push(props);
          return React.createElement("div", { id: props.id, "data-mic": true });
        },
      },
    },
  ).default;
  const html = renderToStaticMarkup(
    React.createElement(
      MobileViewContext.Provider,
      { value: true },
      React.createElement(TaskTitleModal),
    ),
  );
  return { doc: new JSDOM(html).window.document, micProps };
};

test("phone title keeps its big filled mic and adds a Confirm with text", () => {
  const empty = renderTitle("");
  assert.equal(empty.micProps.at(-1).hasText, false);
  assert.equal(empty.doc.querySelector('[aria-label="Confirm title"]'), null);

  const typed = renderTitle("Ship the phone fix");
  assert.equal(typed.micProps.at(-1).hasText, false);
  const confirm = typed.doc.querySelector('[aria-label="Confirm title"]');
  assert.ok(confirm);
  assert.equal(confirm.getAttribute("type"), "button");
});
