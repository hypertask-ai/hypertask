const assert = require('node:assert/strict');
const test = require('node:test');
const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const { JSDOM } = require('jsdom');
const { loadModule } = require('./helpers/loadModule.cjs');
const noop = () => {};
const context = {
  currentFocusedElement: null, editMode: null, setEditMode: noop,
  formValues: { title: '', description: '' }, handleChange: noop,
  setCurrentFocusedElement: noop, closeHandler: noop,
};
const stubs = {
  '@/lib/contexts/deviceContext': { useDeviceContext: () => false },
  '@/hooks/Task Detail/useSetStickyHeight': { default: () => ({ dynamicElementRef: React.createRef() }) },
  '@/hooks/MultiPages/useClickOutside': { default: noop },
  '@/lib/tours/context/TourContext': { useTourContext: () => ({ endTour: noop }) },
  '@/components/RTE/Components/AudioButton': { AudioButton: () => null },
  '@/hooks/useFlag': { useFlag: () => false },
  '@/lib/contexts/Multipages/CreateTaskGloballyContexts/useContextCreateTaskModal': { useContextCreateTaskModal: () => context },
};
const cache = new Map();
const { MobileViewContext } = loadModule('src/lib/contexts/mobileContext.tsx', stubs, { cache });
const titleModule = loadModule('src/components/Modals/CreateTaskGloballyModal/TaskTitleModal.tsx', stubs, { cache });
const TaskTitleModal = titleModule.default ?? titleModule;

async function checkExpansion({ mobile }) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://app.hypertask.ai' });
  const globals = ['window', 'document', 'navigator', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT'];
  const previous = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(global, key)]));
  Object.defineProperty(global, 'window', { configurable: true, value: dom.window });
  Object.defineProperty(global, 'document', { configurable: true, value: dom.window.document });
  Object.defineProperty(global, 'navigator', { configurable: true, value: dom.window.navigator });
  global.requestAnimationFrame = () => 1;
  global.cancelAnimationFrame = noop;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  dom.window.HTMLElement.prototype.attachEvent = noop;
  dom.window.HTMLElement.prototype.detachEvent = noop;
  Object.defineProperty(dom.window.HTMLTextAreaElement.prototype, 'scrollHeight', {
    get() { return this.closest('[data-title-wrapper]').style.display === 'none' ? 0 : (this.value.length > 40 ? 81 : 37); },
  });
  context.formValues.title = '';
  const reactRoot = createRoot(document.getElementById('root'));
  const render = visible => React.createElement(MobileViewContext.Provider, { value: mobile },
    React.createElement('div', { 'data-title-wrapper': true, style: { display: visible ? 'contents' : 'none' } },
      React.createElement(TaskTitleModal, { mobileCompact: mobile, mobileTitleVisible: visible })));
  try {
    await act(async () => reactRoot.render(render(false)));
    await act(async () => reactRoot.render(render(false)));
    const textarea = document.querySelector('textarea');
    assert.equal(textarea.style.height, '0px', 'hidden mount measures zero');
    await act(async () => reactRoot.render(render(true)));
    if (mobile) {
      assert.ok(parseFloat(textarea.style.height) >= 24, 'expanded phone title must regain a real height');
      context.formValues.title = 'A long title that wraps onto several lines on the phone screen';
      await act(async () => reactRoot.render(render(true)));
      assert.equal(textarea.style.height, '81px', 'typed titles still autosize');
      await act(async () => reactRoot.render(render(false)));
      await act(async () => reactRoot.render(render(true)));
      assert.equal(textarea.style.height, '81px', 'reopening restores the wrapped title height');
    } else {
      assert.equal(textarea.style.height, '0px', 'desktop retains the existing autosize triggers');
    }
  } finally {
    await act(async () => reactRoot.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
  }
}

test('phone New Task title remeasures when expanded after hidden mount', () => checkExpansion({ mobile: true }));
test('desktop New Task title retains existing measurement triggers', () => checkExpansion({ mobile: false }));
