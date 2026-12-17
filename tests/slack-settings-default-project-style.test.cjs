const assert = require("node:assert/strict");
const path = require("node:path");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const test = require("node:test");
const { createJiti } = require("jiti");
const { stubModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");

test("Slack default project select uses the flat settings control style", (t) => {
  stubModule(t, "@tanstack/react-query", {
    useQuery: () => ({
      data: {
        install: {
          defaultProjectId: 1,
          slackTeamId: "slack-team",
          slackTeamName: "Workspace",
        },
      },
      error: null,
      isLoading: false,
    }),
    useQueryClient: () => ({
      invalidateQueries: async () => {},
      setQueryData: () => {},
    }),
  });
  stubModule(t, "next/navigation", {
    useSearchParams: () => new URLSearchParams(),
  });
  stubModule(t, "src/components/Modals/Settings/SettingsCard.tsx", {
    default: ({ children }) => React.createElement("div", null, children),
  });
  stubModule(
    t,
    "src/components/Modals/Settings/SettingsBillingRow.tsx",
    {
      BillingActionRow: ({ action }) => React.createElement("div", null, action),
      settingsActionButtonClass: "",
    },
  );
  stubModule(
    t,
    "src/components/Modals/Settings/SettingsSectionShell.tsx",
    {
      default: ({ children }) => React.createElement("section", null, children),
    },
  );
  stubModule(
    t,
    "src/components/Modals/Settings/useSettingsTeam.ts",
    {
      useSettingsTeam: () => ({
        projects: [{ id: 1, name: "Project", teamId: "team-1" }],
        teamId: "team-1",
      }),
    },
  );

  const previousReact = global.React;
  global.React = React;
  try {
    const jiti = createJiti(__filename, {
      interopDefault: true,
      jsx: true,
      alias: { "@": path.join(root, "src") },
    });
    const SlackSection = jiti(
      path.join(root, "src/components/Modals/Settings/SlackSection.tsx"),
    ).default;

    const html = renderToStaticMarkup(React.createElement(SlackSection));
    const select = html.match(
      /<select[^>]*aria-label="Default Slack project"[^>]*>/,
    )?.[0];

    assert.ok(select, "default project select should render for a connected workspace");
    assert.doesNotMatch(select, /\bshadow(?:-|\[)/);
  } finally {
    if (previousReact === undefined) delete global.React;
    else global.React = previousReact;
  }
});
