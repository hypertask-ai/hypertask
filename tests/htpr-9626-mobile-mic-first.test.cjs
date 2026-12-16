const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");
const { withPalette } = require("./helpers/compose-task-palette-fixture.cjs");

const FLAG = "htpr-9626-mobile-mic-first";
const noop = () => {};

test("the phone mic-first change is a new Owner and QA flag", () => {
  const flag = loadModule(
    "src/lib/flags/definitions/htpr-9626-mobile-mic-first.ts",
  ).default;
  assert.equal(flag.key, FLAG);
  assert.equal(flag.kind, "improvement");
  assert.equal(flag.defaultMode, "OWNER_AND_QA");
});

const taskWriter = async (t, enabled, check) => {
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
      if (enabled) {
        fixture.flags[FLAG] = true;
        await fixture.rerender();
      }
      await check(fixture, micProps);
    },
  );
};

test("phone task writer keeps the big filled mic on the right and shows Send with text", async (t) => {
  await taskWriter(t, true, async ({ type }, micProps) => {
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

test("phone task writer keeps the compact mic and Send when the flag is off", async (t) => {
  await taskWriter(t, false, async ({ type }, micProps) => {
    const writer = document.querySelector("[data-compose-task-writer]");
    const mic = writer.querySelector('[aria-label="Start dictation"]');
    const send = writer.querySelector('[aria-label="Send message"]');
    assert.equal(micProps.at(-1).mobilePresentation, "compact");
    assert.equal(micProps.at(-1).mobilePrimaryTone, "primary");
    assert.ok(send);
    assert.notStrictEqual(send.parentElement, mic.parentElement.parentElement);
    await type("Fix the phone writer");
    assert.equal(micProps.at(-1).hasText, true);
  });
});

const renderTitle = (enabled, title) => {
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
      "@/hooks/useFlag": { useFlag: () => enabled },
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

test("phone title keeps its big filled mic and adds a Confirm with text while the flag is on", () => {
  const empty = renderTitle(true, "");
  assert.equal(empty.micProps.at(-1).hasText, false);
  assert.equal(empty.doc.querySelector('[aria-label="Confirm title"]'), null);

  const typed = renderTitle(true, "Ship the phone fix");
  assert.equal(typed.micProps.at(-1).hasText, false);
  const confirm = typed.doc.querySelector('[aria-label="Confirm title"]');
  assert.ok(confirm);
  assert.equal(confirm.getAttribute("type"), "button");
});

test("phone title keeps today's grey mic and no Confirm when the flag is off", () => {
  const empty = renderTitle(false, "");
  assert.equal(empty.micProps.at(-1).hasText, false);
  assert.equal(empty.doc.querySelector('[aria-label="Confirm title"]'), null);

  const typed = renderTitle(false, "Ship the phone fix");
  assert.equal(typed.micProps.at(-1).hasText, true);
  assert.equal(typed.doc.querySelector('[aria-label="Confirm title"]'), null);
});
