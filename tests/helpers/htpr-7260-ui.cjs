const path = require("node:path");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./loadModule.cjs");
const root = path.resolve(__dirname, "../..");

function loader(mocks = {}) {
  const cache = new Map();
  const stubs = new Proxy(mocks, {
    has: (target, specifier) => specifier in target || (typeof specifier === "string" && specifier.endsWith(".scss")),
    get: (target, specifier) => specifier in target ? { __esModule: true, ...target[specifier] } : {},
  });
  return file => loadModule(file, stubs, { cache, globals: { React } });
}

function mount() {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai/project-15" });
  const values = { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    navigator: dom.window.navigator, React, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(global, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(global, key, { value, configurable: true, writable: true });
  const container = document.getElementById("root");
  const reactRoot = createRoot(container);
  const queryClient = new QueryClient();
  return {
    container,
    render: element => React.act(() => reactRoot.render(React.createElement(QueryClientProvider, { client: queryClient }, element))),
    close() {
      React.act(() => reactRoot.unmount());
      dom.window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(global, key, descriptor);
        else delete global[key];
      }
    },
  };
}

module.exports = { loader, mount, React, root };
