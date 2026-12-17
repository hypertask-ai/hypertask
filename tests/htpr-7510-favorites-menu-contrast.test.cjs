const test = require("node:test");
const assert = require("node:assert/strict");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");

const triggerClass = "dropdown border-[1px] border-text-light-gray items-center relative flex rounded cursor-pointer";
const dividerClass = "border-l-[1px]  px-2 py-[2px] h-full grid place-items-center border-text-light-gray";
const listClass = "dropdown-menu absolute flex max-h-[364px] w-[244px] cursor-auto flex-col overflow-y-scroll rounded-sm bg-modalBackground shadow-customshadow-2 p-4 text-white-black";
const resetClass = "cursor-pointer font-medium pb-[1px] mb-[8px] text-white-black hover:bg-hover-active";
const boardClass = "flex h-[36px] cursor-pointer items-center rounded-sm px-3 text-dense font-medium hover:bg-hover-active text-white-black";

test("favorites menu: contrast classes, slots, scrolling and selection", async () => {
  const ui = mount();
  const scrolls = [];
  const writes = [];
  const refetches = [];
  const teams = [{ id: 1, title: "Team", projects: [{ id: 42, title: "Board" }] }];
  const favorites = [];
  const user = { id: 985, UserSettingId: 12 };
  const box = ({ children, className, id }) => React.createElement("div", { className, id }, children);
  const load = loader({
    "@/store": { currentUserAtom: {} },
    "@/lib/state": { useRecoilState: () => [user, () => {}] },
    "@/hooks/MultiPages/useGetAllFavorites": { useGetAllFavorites: () => ({ data: favorites }) },
    "@/hooks/MultiPages/useGetAllTeamsMinimal": { useGetAllTeamsMinimal: () => ({ data: teams }) },
    "@tanstack/react-query": { useQueryClient: () => ({ refetchQueries: query => refetches.push(query) }) },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/components/Common/CommonModalComponents": { ModalContainerCustom: box, ModalHeaderComp: box },
    "reactstrap": { ModalBody: box },
    "@/lib/httpClient": {
      postJson: async (...args) => writes.push(["post", ...args]),
      putJson: async (...args) => writes.push(["put", ...args]),
    },
  });
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const originalScroll = HTMLElement.prototype.scrollIntoView;
  let listTop = 300;
  const clippingBottoms = new Map();
  window.innerHeight = 600;
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.id === "dropdownSelectors") return { top: listTop - 30, bottom: listTop };
    if (clippingBottoms.has(this)) return { top: 0, bottom: clippingBottoms.get(this) };
    return originalRect.call(this);
  };
  HTMLElement.prototype.scrollIntoView = function (options) { scrolls.push({ id: this.id, options }); };
  try {
    const Dialog = load("src/components/Modals/ManageFavorites/index.tsx").default;
    ui.render(React.createElement(Dialog, { onClose() {} }));
    const triggers = [...ui.container.querySelectorAll('[id="dropdownSelectors"]')];
    assert.equal(triggers.length, 10);
    for (const trigger of triggers) {
      assert.equal(trigger.className, triggerClass);
      assert.equal(trigger.children[1].className, dividerClass);
      React.act(() => trigger.firstElementChild.click());
      const list = ui.container.querySelector("#listContainer");
      assert.equal(list.parentElement, trigger);
      assert.equal(list.style.top, "100%");
      assert.equal(list.style.bottom, "auto");
      assert.equal(list.className, listClass);
      assert.equal(list.firstElementChild.className, resetClass);
      assert.equal(list.firstElementChild.textContent, "Do Nothing");
      assert.equal(list.querySelector("span").className, "text-micro font-semibold uppercase tracking-wider text-text-light-gray");
      const board = [...list.querySelectorAll("li")].find(item => item.textContent === "Board");
      assert.equal(board.className, boardClass);
      assert.equal(ui.container.querySelectorAll('[id="dropdownSelectors"]').length, 10);
      assert.equal(list.style.maxHeight, "292px");
      assert.deepEqual(scrolls, []);
      if (trigger !== triggers.at(-1)) React.act(() => trigger.firstElementChild.click());
    }
    assert.equal(scrolls.length, 0);
    const list = ui.container.querySelector("#listContainer");
    listTop = 320;
    window.innerHeight = 640;
    React.act(() => window.dispatchEvent(new window.Event("resize")));
    assert.equal(list.style.maxHeight, "312px");
    window.innerHeight = 400;
    React.act(() => window.dispatchEvent(new window.Event("resize")));
    assert.equal(list.style.maxHeight, "282px");
    assert.equal(list.style.top, "auto");
    assert.equal(list.style.bottom, "100%");
    window.innerHeight = 1000;
    React.act(() => window.dispatchEvent(new window.Event("resize")));
    assert.equal(list.style.maxHeight, "364px");
    const scroller = list.parentElement.parentElement;
    scroller.style.overflowY = "auto";
    clippingBottoms.set(scroller, 560);
    React.act(() => window.dispatchEvent(new window.Event("resize")));
    assert.equal(list.style.maxHeight, "232px");
    const outerClip = scroller.parentElement;
    outerClip.style.overflowY = "hidden";
    clippingBottoms.set(outerClip, 520);
    React.act(() => window.dispatchEvent(new window.Event("resize")));
    assert.equal(list.style.maxHeight, "192px");
    assert.equal(list.style.top, "100%");
    listTop = 450;
    React.act(() => window.dispatchEvent(new window.Event("resize")));
    assert.equal(list.style.maxHeight, "364px");
    assert.equal(list.style.bottom, "100%");
    listTop = 320;
    window.innerHeight = 500;
    React.act(() => window.dispatchEvent(new window.Event("resize")));
    assert.equal(list.style.maxHeight, "172px");
    assert.equal(scrolls.length, 0);
    const board = [...ui.container.querySelectorAll("#listContainer li")].find(item => item.textContent === "Board");
    await React.act(async () => board.click());
    assert.deepEqual(writes, [["post", "/api/favorites/addEditFavorites", { userSettingId: 12, index: 0, projectId: 42 }]]);
    assert.equal(ui.container.querySelector("#listContainer"), null);
    React.act(() => triggers[0].firstElementChild.click());
    await React.act(async () => ui.container.querySelector("#listContainer li").click());
    assert.deepEqual(writes[1], ["put", "/api/favorites/addEditFavorites", { userSettingId: 12, index: 1, projectId: -1 }]);
    assert.deepEqual(refetches, [{ queryKey: ["getAllFavorites"] }, { queryKey: ["getAllFavorites"] }]);
    assert.equal(ui.container.querySelector("#listContainer"), null);
    assert.equal(scrolls.length, 0);
  } finally {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
    HTMLElement.prototype.scrollIntoView = originalScroll;
    ui.close();
  }
});
