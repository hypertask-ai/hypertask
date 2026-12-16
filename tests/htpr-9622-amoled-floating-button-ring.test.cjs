const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const COMPONENT = "src/components/Global/MobileFloatingActionButton.tsx";
const HAIRLINE = "[.amoled_&]:[--bs-border-color:var(--border-light-gray-thin)]";
const DOCK_BOTTOM =
  "calc(max(var(--mobile-dock-h, 0px), calc(65px + env(safe-area-inset-bottom, 0px))) + 16px + env(safe-area-inset-bottom))";

function ringControl() {
  const Button = loadModule(COMPONENT, {
    "next/navigation": { usePathname: () => "/project" },
    "@/hooks/useFlag": { useFlag: () => false },
  }).default;
  return {
    render: (props = {}) =>
      Button({
        ariaLabel: "Create task",
        icon: null,
        onClick: () => {},
        ...props,
      }),
  };
}

function classes(button) {
  return String(button.props.className).split(/\s+/).filter(Boolean);
}

test("the phone button takes the AMOLED hairline", () => {
  const button = ringControl().render();
  assert.ok(classes(button).includes(HAIRLINE));
});

test("the smaller stacked AI button keeps its size and takes the AMOLED hairline", () => {
  const applied = classes(ringControl().render({ size: "secondary", stackOffset: 60 }));
  assert.ok(applied.includes("h-10"));
  assert.ok(applied.includes("w-10"));
  assert.ok(applied.includes(HAIRLINE));
});

test("the default phone button keeps its larger size and takes the AMOLED hairline", () => {
  const applied = classes(ringControl().render());
  assert.ok(applied.includes("h-12"));
  assert.ok(applied.includes("w-12"));
  assert.ok(applied.includes(HAIRLINE));
});

test("the stack offset and dock offset are unchanged by the ring", () => {
  const control = ringControl();
  assert.equal(
    control.render({ size: "secondary", stackOffset: 60 }).props.style.transform,
    "translateY(-60px)",
  );
  assert.equal(control.render().props.style.bottom, DOCK_BOTTOM);
  assert.equal(
    control.render({ bottomOffset: 72 }).props.style.bottom,
    "calc(72px + 16px)",
  );
});

test("every render keeps the same ring and the plain border classes", () => {
  const control = ringControl();
  const first = control.render();
  const second = control.render();
  assert.equal(classes(second).join(" "), classes(first).join(" "));
  for (const name of ["border", "border-border-light-gray-thin", "rounded-full", "md:hidden"]) {
    assert.ok(classes(first).includes(name), name);
  }
  assert.equal(first.props.className, first.props.className.trim());
});
