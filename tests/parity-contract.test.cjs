const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const yaml = require("js-yaml");

test("AI Chat inventory is formatting-independent and wrapper-independent", async () => {
  const root = path.resolve(__dirname, "..");
  const typescript = require("typescript");
  const { collectAiChatToolNames } = await import(
    path.join(root, "scripts/parity-ai-chat-inventory.mjs")
  );
  const source = `
    function buildTools(): ToolSet {
      const tools: ToolSet = {
  "hypertask_wrapped": withErrors(
      tool({ execute: async () => ({}) })
    ),
            hypertask_indented:
      buildTool(),
      unrelated: tool({}),
    };
      Object.seal(tools);
      return tools;
    }
  `;

  assert.deepEqual(collectAiChatToolNames(typescript, source), [
    "hypertask_indented",
    "hypertask_wrapped",
    "unrelated",
  ]);
});

test("AI Chat inventory rejects spreads instead of silently omitting tools", async () => {
  const root = path.resolve(__dirname, "..");
  const typescript = require("typescript");
  const { collectAiChatToolNames } = await import(
    path.join(root, "scripts/parity-ai-chat-inventory.mjs")
  );

  assert.throws(
    () =>
      collectAiChatToolNames(
        typescript,
        "function buildTools() { const tools: ToolSet = { ...otherTools() }; Object.seal(tools); return tools; }",
      ),
    /spread assignment/,
  );
});

test("AI Chat inventory rejects post-initialization catalog mutations", async () => {
  const root = path.resolve(__dirname, "..");
  const typescript = require("typescript");
  const { collectAiChatToolNames } = await import(
    path.join(root, "scripts/parity-ai-chat-inventory.mjs")
  );
  assert.throws(
    () =>
      collectAiChatToolNames(
        typescript,
        "function buildTools() { const tools: ToolSet = { hypertask_one: tool({}) }; Object.seal(tools); tools.hypertask_two = tool({}); return tools; }",
      ),
    /mutated after initialization/,
  );
  assert.throws(
    () =>
      collectAiChatToolNames(
        typescript,
        "function buildTools() { const tools: ToolSet = { hypertask_one: tool({}) }; Object.seal(tools); Object.assign(tools, { hypertask_two: tool({}) }); return tools; }",
      ),
    /mutated after initialization/,
  );
});

test("AI Chat inventory requires immediate runtime catalog sealing", async () => {
  const root = path.resolve(__dirname, "..");
  const typescript = require("typescript");
  const { collectAiChatToolNames } = await import(
    path.join(root, "scripts/parity-ai-chat-inventory.mjs")
  );
  assert.throws(
    () =>
      collectAiChatToolNames(
        typescript,
        "function buildTools() { const tools: ToolSet = { hypertask_one: tool({}) }; const alias = tools; alias.hypertask_two = tool({}); return tools; }",
      ),
    /sealed immediately/,
  );
});

test("AI Chat inventory rejects a sealed decoy outside the runtime buildTools catalog", async () => {
  const root = path.resolve(__dirname, "..");
  const typescript = require("typescript");
  const { collectAiChatToolNames } = await import(
    path.join(root, "scripts/parity-ai-chat-inventory.mjs")
  );
  assert.throws(
    () =>
      collectAiChatToolNames(
        typescript,
        "const tools: ToolSet = { hypertask_decoy: tool({}) }; Object.seal(tools); function buildTools() { const runtime = { hypertask_live: tool({}) }; return runtime; }",
      ),
    /declared by buildTools/,
  );
  assert.throws(
    () =>
      collectAiChatToolNames(
        typescript,
        "function buildTools() { const tools: ToolSet = { hypertask_decoy: tool({}) }; Object.seal(tools); const runtime = { hypertask_live: tool({}) }; return runtime; }",
      ),
    /canonical runtime path/,
  );
});

test("API inventory accepts only actual exported route methods", async () => {
  const root = path.resolve(__dirname, "..");
  const typescript = require("typescript");
  const { collectApiRouteMethods } = await import(
    path.join(root, "scripts/parity-ai-chat-inventory.mjs")
  );
  assert.deepEqual(
    collectApiRouteMethods(
      typescript,
      "export async function GET() {} const handler = () => {}; export { handler as POST }; export const DELETE = handler; const fake = value as PUT;",
    ),
    ["DELETE", "GET", "POST"],
  );
  assert.deepEqual(
    collectApiRouteMethods(
      typescript,
      "export async function POST() {} const fake = value as GET;",
    ),
    ["POST"],
  );
});

test("MCP inventory accepts formatting but rejects spreads", async () => {
  const root = path.resolve(__dirname, "..");
  const typescript = require("typescript");
  const { collectMcpRegistryVariables } = await import(
    path.join(root, "scripts/parity-ai-chat-inventory.mjs")
  );
  assert.deepEqual(
    collectMcpRegistryVariables(
      typescript,
      "import { oneTool } from './one.tool'; export const MCP_TOOLS = [oneTool]; Object.freeze(MCP_TOOLS);",
    ),
    [{ variable: "oneTool", importedFrom: "./one.tool" }],
  );
  assert.throws(
    () =>
      collectMcpRegistryVariables(
        typescript,
        "const extra = []; export const MCP_TOOLS = [...extra]; Object.freeze(MCP_TOOLS);",
      ),
    /uses a spread/,
  );
  assert.throws(
    () =>
      collectMcpRegistryVariables(
        typescript,
        "import { oneTool } from './one.tool'; let MCP_TOOLS = [oneTool]; MCP_TOOLS.push(oneTool);",
      ),
    /exported const frozen immediately/,
  );
});

test("HyperAI inventory requires a direct one-to-one MCP registry map", async () => {
  const root = path.resolve(__dirname, "..");
  const typescript = require("typescript");
  const { assertHyperAiCanonicalRegistry } = await import(
    path.join(root, "scripts/parity-ai-chat-inventory.mjs")
  );
  assert.doesNotThrow(() =>
    assertHyperAiCanonicalRegistry(
      typescript,
      "import { MCP_TOOLS } from '@/lib/mcp-server/tools'; function createHyperAiTools() { return Object.fromEntries((MCP_TOOLS as Tool[]).map((mcpTool) => { return [mcpTool.name, convert(mcpTool)]; })); }",
    ),
  );
  assert.throws(
    () =>
      assertHyperAiCanonicalRegistry(
        typescript,
        "import { MCP_TOOLS } from '@/lib/mcp-server/tools'; function createHyperAiTools() { return Object.fromEntries(MCP_TOOLS.filter(Boolean).map(convert)); }",
      ),
    /must map the canonical MCP_TOOLS registry directly/,
  );
  assert.throws(
    () =>
      assertHyperAiCanonicalRegistry(
        typescript,
        "import { MCP_TOOLS } from '@/lib/mcp-server/tools'; function createHyperAiTools() { return Object.fromEntries(MCP_TOOLS.map((mcpTool) => { return ['renamed', convert(mcpTool)]; })); }",
      ),
    /must return each canonical mcpTool.name unchanged/,
  );
  assert.throws(
    () =>
      assertHyperAiCanonicalRegistry(
        typescript,
        "import { MCP_TOOLS } from '@/lib/mcp-server/tools'; function createHyperAiTools() { return Object.fromEntries(MCP_TOOLS.map((mcpTool) => { if (flag) return ['renamed', convert(mcpTool)]; return [mcpTool.name, convert(mcpTool)]; })); }",
      ),
    /one unconditional canonical return/,
  );
  assert.throws(
    () =>
      assertHyperAiCanonicalRegistry(
        typescript,
        "import { MCP_TOOLS as OTHER } from '@/lib/mcp-server/tools'; const MCP_TOOLS = []; function createHyperAiTools() { return Object.fromEntries(MCP_TOOLS.map((mcpTool) => { return [mcpTool.name, convert(mcpTool)]; })); }",
      ),
    /must resolve to the canonical named import/,
  );
});

test("five-surface parity catalog has no unreviewed drift", () => {
  const root = path.resolve(__dirname, "..");
  const result = spawnSync(
    process.execPath,
    ["scripts/parity-contract.mjs", "--check"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test("unregistered entries give a CI Boss handoff without masking ambiguous mappings", (t) => {
  const root = path.resolve(__dirname, "..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "parity-route-"));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, "config/parity/generated-inventory.json"), "utf8"),
  );
  const contract = JSON.parse(
    fs.readFileSync(path.join(root, "config/parity/contract.json"), "utf8"),
  );
  const entry = "hyci115 unknown-route";
  const capabilities = path.join(temporary, "capabilities.json");
  const contractPath = path.join(temporary, "contract.json");
  fs.writeFileSync(
    capabilities,
    JSON.stringify({
      commands: [...baseline.surfaces.cli, entry].map((name) => ({ name })),
    }),
  );
  const validate = () => {
    fs.writeFileSync(contractPath, JSON.stringify(contract));
    return spawnSync(
      process.execPath,
      [
        "scripts/parity-contract.mjs",
        "--validate-only",
        "--contract",
        contractPath,
        "--baseline",
        "config/parity/generated-inventory.json",
        "--cli-capabilities",
        capabilities,
      ],
      { cwd: root, encoding: "utf8" },
    );
  };

  const missing = validate();
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /cli: hyci115 unknown-route matched 0 jobs/);
  assert.match(missing.stderr, /docs\/ci\.md#registering-new-command-routes/);
  assert.match(missing.stderr, /https:\/\/app\.hypertask\.ai\/detail\/project-11514\/115/);
  assert.match(missing.stderr, /Hypertask CI board 11514/);
  assert.match(missing.stderr, /CI Boss owns protection updates/);
  assert.match(missing.stderr, /app ticket\/PR, exact error, and desired route, surface, and job/);
  assert.match(missing.stderr, /trusted production policy before the app rebase and rerun/);

  contract.jobs[0].matches.cli.push(`^${entry}$`);
  const registered = validate();
  assert.equal(registered.status, 0, `${registered.stdout}\n${registered.stderr}`);

  contract.jobs[1].matches.cli.push(`^${entry}$`);
  const ambiguous = validate();
  assert.notEqual(ambiguous.status, 0);
  assert.match(ambiguous.stderr, /cli: hyci115 unknown-route matched 2 jobs/);
  assert.doesNotMatch(ambiguous.stderr, /Registration: docs\/ci\.md#registering-new-command-routes/);
});

test("trusted validation rejects removals and permits only bounded concrete transitions", () => {
  const root = path.resolve(__dirname, "..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "parity-contract-"));
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, "config/parity/generated-inventory.json"), "utf8"),
  );
  baseline.surfaces.api.push("GET /api/mcp/removed-from-candidate");
  const removalBaseline = path.join(temporary, "removal-baseline.json");
  fs.writeFileSync(removalBaseline, JSON.stringify(baseline));
  const removed = spawnSync(
    process.execPath,
    [
      "scripts/parity-contract.mjs",
      "--validate-only",
      "--contract",
      "config/parity/contract.json",
      "--baseline",
      removalBaseline,
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.notEqual(removed.status, 0);
  assert.match(removed.stderr, /Trusted parity entries were removed/);

  const contract = JSON.parse(
    fs.readFileSync(path.join(root, "config/parity/contract.json"), "utf8"),
  );
  const webhooks = contract.jobs.find((job) => job.id === "webhooks.manage");
  webhooks.matches.cli = [
    ...(webhooks.matches.cli ?? []),
    "^webhooks future$",
  ];
  if (webhooks.exclusions) delete webhooks.exclusions.cli;
  webhooks.planned = {
    ...(webhooks.planned ?? {}),
    cli: {
      issue: "https://app.hypertask.ai/detail/project-15/5361",
      expires: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10),
      entries: ["webhooks future"],
    },
  };
  const transitionContract = path.join(temporary, "transition-contract.json");
  fs.writeFileSync(transitionContract, JSON.stringify(contract));
  const transition = spawnSync(
    process.execPath,
    [
      "scripts/parity-contract.mjs",
      "--validate-only",
      "--contract",
      transitionContract,
      "--baseline",
      "config/parity/generated-inventory.json",
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(transition.status, 0, `${transition.stdout}\n${transition.stderr}`);

  const completedContract = JSON.parse(
    fs.readFileSync(path.join(root, "config/parity/contract.json"), "utf8"),
  );
  const completedEntry = Object.entries(baseline.assignments.api).find(
    ([, jobId]) => jobId === "webhooks.manage",
  )[0];
  const completedJob = completedContract.jobs.find(
    (job) => job.id === "webhooks.manage",
  );
  completedJob.planned = {
    ...(completedJob.planned ?? {}),
    api: {
      issue: "https://app.hypertask.ai/detail/project-15/5361",
      expires: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10),
      entries: [completedEntry],
    },
  };
  const cleanedCandidate = structuredClone(completedContract);
  const cleanedJob = cleanedCandidate.jobs.find(
    (job) => job.id === "webhooks.manage",
  );
  delete cleanedJob.planned.api;
  if (Object.keys(cleanedJob.planned).length === 0) delete cleanedJob.planned;
  const completedContractPath = path.join(temporary, "completed-contract.json");
  const cleanedCandidatePath = path.join(temporary, "cleaned-candidate.json");
  fs.writeFileSync(completedContractPath, JSON.stringify(completedContract));
  fs.writeFileSync(cleanedCandidatePath, JSON.stringify(cleanedCandidate));
  const cleaned = spawnSync(
    process.execPath,
    [
      "scripts/parity-contract.mjs",
      "--validate-only",
      "--contract",
      completedContractPath,
      "--baseline",
      "config/parity/generated-inventory.json",
      "--candidate-contract",
      cleanedCandidatePath,
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(cleaned.status, 0, `${cleaned.stdout}\n${cleaned.stderr}`);
  const stale = spawnSync(
    process.execPath,
    [
      "scripts/parity-contract.mjs",
      "--validate-only",
      "--contract",
      completedContractPath,
      "--baseline",
      "config/parity/generated-inventory.json",
      "--candidate-contract",
      completedContractPath,
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /transition is complete and must be removed/);
});

test("trusted validation recomputes candidate artifacts without executing candidate code", () => {
  const root = path.resolve(__dirname, "..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "parity-artifacts-"));
  const staleInventory = path.join(temporary, "generated-inventory.json");
  const staleReport = path.join(temporary, "five-surface-parity.md");
  fs.copyFileSync(
    path.join(root, "config/parity/generated-inventory.json"),
    staleInventory,
  );
  fs.copyFileSync(
    path.join(root, "docs/parity.md"),
    staleReport,
  );
  fs.appendFileSync(staleInventory, " ");

  const result = spawnSync(
    process.execPath,
    [
      "scripts/parity-contract.mjs",
      "--validate-only",
      "--contract",
      "config/parity/contract.json",
      "--baseline",
      "config/parity/generated-inventory.json",
      "--candidate-contract",
      "config/parity/contract.json",
      "--candidate-inventory",
      staleInventory,
      "--candidate-report",
      staleReport,
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /generated-inventory\.json is stale/);
});

test("trusted validation rejects candidate replacement of the canonical policy", () => {
  const root = path.resolve(__dirname, "..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "parity-policy-"));
  const contract = JSON.parse(
    fs.readFileSync(path.join(root, "config/parity/contract.json"), "utf8"),
  );
  contract.jobs = [
    {
      id: "everything",
      title: "Everything",
      matches: {
        api: [".*"],
        mcp: [".*"],
        cli: [".*"],
        ai_chat: [".*"],
        hyperai: [".*"],
      },
    },
  ];
  const candidateContract = path.join(temporary, "contract.json");
  fs.writeFileSync(candidateContract, JSON.stringify(contract));
  const result = spawnSync(
    process.execPath,
    [
      "scripts/parity-contract.mjs",
      "--validate-only",
      "--contract",
      "config/parity/contract.json",
      "--baseline",
      "config/parity/generated-inventory.json",
      "--candidate-contract",
      candidateContract,
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Trusted parity policy evolution failed/);
});

test("trusted parity workflows pin the current native CLI and carry no transition", () => {
  const root = path.resolve(__dirname, "..");
  const runnerPackage = JSON.parse(
    fs.readFileSync(path.join(root, "config/parity/runner/package.json"), "utf8"),
  );
  const runnerLock = JSON.parse(
    fs.readFileSync(path.join(root, "config/parity/runner/package-lock.json"), "utf8"),
  );
  const contract = JSON.parse(
    fs.readFileSync(path.join(root, "config/parity/contract.json"), "utf8"),
  );
  const packageName = "@hypertask/hypertask_cli";
  const lockedPackage = runnerLock.packages[`node_modules/${packageName}`];
  const workflowJobs = [
    [".github/workflows/ci-tests.yml", "production-cli-parity"],
    [".github/workflows/parity-contract-trusted.yml", "parity-contract-trusted"],
  ].map(([relative, jobName]) => {
    const workflow = yaml.load(
      fs.readFileSync(path.join(root, relative), "utf8"),
    );
    return [jobName, workflow.jobs?.[jobName]];
  });

  for (const [, job] of workflowJobs) {
    assert.ok(job);
    assert.ok(
      job["continue-on-error"] === undefined ||
        job["continue-on-error"] === false,
    );
    for (const step of job.steps ?? []) {
      assert.ok(
        step["continue-on-error"] === undefined ||
          step["continue-on-error"] === false,
      );
      assert.deepEqual(
        Object.keys(step.env ?? {}).filter((key) =>
          key.startsWith("TRUSTED_CLI_"),
        ),
        [],
      );
    }
    const allRunSource = (job.steps ?? [])
      .map((step) => step.run)
      .filter((run) => typeof run === "string")
      .join("\n");
    assert.doesNotMatch(allRunSource, /\bGITHUB_ENV\b/);
    assert.doesNotMatch(allRunSource, /\bTRUSTED_CLI_[A-Z_]+\s*=/);
  }

  const productionJob = workflowJobs[0][1];
  const verifierJob = workflowJobs[1][1];
  assert.equal(productionJob.env.TRUSTED_CLI_PACKAGE, packageName);
  assert.equal(verifierJob.env.TRUSTED_CLI_PACKAGE, packageName);
  assert.equal(productionJob.env.TRUSTED_CLI_VERSION, contract.cliPackage.version);
  assert.equal(verifierJob.env.TRUSTED_CLI_VERSION, contract.cliPackage.version);
  for (const job of [productionJob, verifierJob]) {
    assert.deepEqual(
      Object.keys(job.env).filter((key) => key.includes("NEXT")),
      [],
    );
    assert.match(job.env.TRUSTED_CLI_VERSION, /^\d+\.\d+\.\d+$/);
    assert.match(job.env.TRUSTED_CLI_BINARY_VERSION, /^\d+\.\d+\.\d+$/);
    assert.match(job.env.TRUSTED_CLI_BINARY_SHA256, /^[a-f0-9]{64}$/);
  }
  assert.equal(
    productionJob.env.TRUSTED_CLI_BINARY_VERSION,
    verifierJob.env.TRUSTED_CLI_BINARY_VERSION,
  );
  assert.equal(
    productionJob.env.TRUSTED_CLI_BINARY_SHA256,
    verifierJob.env.TRUSTED_CLI_BINARY_SHA256,
  );
  assertBinaryPinsMatchLatestRelease(root, contract.latestCliRelease.version);
  assert.match(
    verifierJob.env.TRUSTED_CLI_NPM_INTEGRITY,
    /^sha512-[A-Za-z0-9+/]+={0,2}$/,
  );
  assert.equal(lockedPackage.integrity, verifierJob.env.TRUSTED_CLI_NPM_INTEGRITY);
  assert.equal(runnerPackage.dependencies[packageName], contract.cliPackage.version);
  assert.equal(lockedPackage.version, contract.cliPackage.version);
  assert.equal(
    runnerLock.packages[""].dependencies[packageName],
    contract.cliPackage.version,
  );

  const productionSteps = productionJob.steps
    .map((step) => [
      step,
      (step.run ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#")),
    ])
    .filter(([, commands]) =>
      commands.some((line) =>
        line.startsWith('LATEST_VERSION=$(npm view "$TRUSTED_CLI_PACKAGE" version'),
      ),
    );
  assert.equal(productionSteps.length, 1);
  const productionCommands = productionSteps[0][1];
  const productionSource = productionCommands.join("\n");
  const productionLogicalCommands = productionSource
    .replace(/\\\n/g, "")
    .split("\n");
  assert.match(
    productionSource,
    /if \[ "\$CONTRACT_VERSION" != "\$TRUSTED_CLI_VERSION" \]; then/,
  );
  assert.match(
    productionLogicalCommands.join("\n"),
    /if ! node scripts\/parity-cli-version\.mjs "\$TRUSTED_CLI_VERSION" "\$LATEST_VERSION"; then/,
  );
  const productionGuards = productionLogicalCommands
    .map((line, index) => (/^if\b.*; then$/.test(line) ? index : -1))
    .filter((index) => index >= 0);
  assert.equal(productionGuards.length, 4);
  for (const guard of productionGuards) {
    let depth = 0;
    let guardEnd = -1;
    let exitsDirectly = false;
    let alternateBranch = false;
    for (let index = guard; index < productionLogicalCommands.length; index += 1) {
      const command = productionLogicalCommands[index];
      if (/^if\b.*; then$/.test(command)) depth += 1;
      if (/^(else|elif\b)/.test(command) && depth === 1) alternateBranch = true;
      if (command === "exit 1" && depth === 1 && !alternateBranch) {
        exitsDirectly = true;
      }
      if (command === "fi") {
        depth -= 1;
        if (depth === 0) {
          guardEnd = index;
          break;
        }
      }
    }
    assert.ok(guardEnd > guard);
    assert.ok(exitsDirectly);
  }
  assert.match(productionSource, /"\$CLI_BINARY" capabilities/);
  assert.doesNotMatch(productionSource, /node_modules\/\.bin\/hypertask/);
  assertNativeBinaryVerified(productionLogicalCommands, "production");

  const verifierSteps = verifierJob.steps
    .map((step) => [
      step,
      (step.run ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#")),
    ])
    .filter(([, commands]) =>
      commands.some((line) =>
        line.includes(
          "releases/download/v${TRUSTED_CLI_BINARY_VERSION}/hypertask-linux-x86_64",
        ),
      ),
    );
  assert.equal(verifierSteps.length, 1);
  const [verifierStep, commands] = verifierSteps[0];
  assert.equal(verifierStep.shell, "bash");
  const verifierSource = commands.join("\n");
  const verifierLogicalCommands = verifierSource
    .replace(/\\\n/g, "")
    .split("\n");
  assert.deepEqual(
    commands.filter((line) => /\b(npm|npx|pnpm|yarn|bun|bunx)\b/.test(line)),
    ['npm ci --prefix "$PARITY_TMP" --ignore-scripts --no-audit --no-fund'],
  );
  assert.match(
    verifierSource,
    /if \[ "\$CONTRACT_PACKAGE" != "\$TRUSTED_CLI_PACKAGE" \] \|\| \[ "\$CONTRACT_VERSION" != "\$TRUSTED_CLI_VERSION" \]; then/,
  );
  assert.match(
    verifierSource,
    /if \(read\("candidate", name\) !== read\("trusted", name\)\) fail\(\);/,
  );
  assert.match(
    verifierSource,
    /cli\.integrity !== process\.env\.TRUSTED_CLI_NPM_INTEGRITY/,
  );
  assert.match(
    verifierSource,
    /--trusted-cli-version "\$TRUSTED_CLI_VERSION"/,
  );
  assert.doesNotMatch(verifierSource, /NEXT|expectedLock|structuredClone/);
  assertNativeBinaryVerified(verifierLogicalCommands, "verifier");

  const downloadCurl = 'curl --fail --location --silent --show-error --retry 4 --retry-delay 2 --retry-all-errors "https://github.com/hypertask-ai/cli/releases/download/v${TRUSTED_CLI_BINARY_VERSION}/hypertask-linux-x86_64" --output "$CLI_BINARY"';
  const downloadCurls = [
    ".github/workflows/ci-tests.yml",
    ".github/workflows/parity-contract-trusted.yml",
  ]
    .flatMap((relative) =>
      fs
        .readFileSync(path.join(root, relative), "utf8")
        .replace(/\\\n\s*/g, "")
        .split("\n"),
    )
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter((line) => line.includes("releases/download/"));
  assert.equal(downloadCurls.length, 3);
  for (const curl of downloadCurls) {
    assert.equal(curl, downloadCurl);
  }
});

test("the candidate CLI parity check runs before merge as well as after it", () => {
  const root = path.resolve(__dirname, "..");
  const workflow = yaml.load(
    fs.readFileSync(path.join(root, ".github/workflows/ci-tests.yml"), "utf8"),
  );
  const job = workflow.jobs["production-cli-parity"];
  assert.ok(workflow.on.pull_request);
  assert.deepEqual(workflow.on.push.branches, ["production"]);
  assert.equal(
    job.if,
    "github.event_name == 'push' || (github.event_name == 'pull_request' && github.event.pull_request.draft == false)",
  );
  assert.ok(workflow.jobs["ci-tests"].needs.includes("production-cli-parity"));

  const commands = job.steps
    .flatMap((step) => (step.run ?? "").replace(/\\\n\s*/g, "").split("\n"))
    .map((line) => line.trim());
  const latestAssignments = commands.filter((line) =>
    /\bLATEST_VERSION=/.test(line),
  );
  assert.equal(
    latestAssignments.length,
    1,
    "pull requests must compare the pin with live npm, never with itself",
  );
  assert.match(
    latestAssignments[0],
    /^LATEST_VERSION=\$\(npm view "\$TRUSTED_CLI_PACKAGE" version --fetch-retries=3\) \|\| \{ echo "::error::.*"; exit 1; \}$/,
  );
  assert.equal(
    commands[commands.indexOf(latestAssignments[0]) + 1],
    'if ! node scripts/parity-cli-version.mjs "$TRUSTED_CLI_VERSION" "$LATEST_VERSION"; then',
  );
  assert.doesNotMatch(commands.join("\n"), /GITHUB_EVENT_NAME/);
  assert.ok(
    commands.includes(
      'node scripts/parity-contract.mjs --check --allow-pending-cli-transition --cli-capabilities "$PARITY_TMP/capabilities.json" --typescript "$PARITY_TMP/node_modules/typescript/lib/typescript.js"',
    ),
  );
});

test("the pinned CLI binary must be the latest GitHub release", (t) => {
  const root = path.resolve(__dirname, "..");
  const job = yaml.load(
    fs.readFileSync(path.join(root, ".github/workflows/ci-tests.yml"), "utf8"),
  ).jobs["production-cli-parity"];
  const releaseSteps = job.steps.filter(
    (step) =>
      step.name === "Verify pinned CLI binary is the latest GitHub release",
  );
  assert.equal(releaseSteps.length, 1);
  const [step] = releaseSteps;
  assert.equal(step.if, undefined);
  assert.equal(step.shell, "bash");
  assert.deepEqual(
    [job, ...job.steps].filter((scope) => scope.env?.GH_TOKEN),
    [step],
  );

  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "parity-release-"));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(temporary, "curl"),
    '#!/bin/sh\nfor url; do :; done\n[ "$url" = "$EXPECTED_URL" ] && [ -n "$FAKE_RELEASE" ] || exit 22\nprintf "%s" "$FAKE_RELEASE"\n',
    { mode: 0o755 },
  );
  const run = (release) =>
    spawnSync("bash", ["-eo", "pipefail", "-c", step.run], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${temporary}${path.delimiter}${process.env.PATH}`,
        GH_TOKEN: "placeholder",
        TRUSTED_CLI_BINARY_VERSION: job.env.TRUSTED_CLI_BINARY_VERSION,
        EXPECTED_URL:
          "https://api.github.com/repos/hypertask-ai/cli/releases/latest",
        FAKE_RELEASE: release,
      },
    });
  const current = run(
    JSON.stringify({ tag_name: `v${job.env.TRUSTED_CLI_BINARY_VERSION}` }),
  );
  assert.equal(current.status, 0, current.stderr);
  const drifted = run(JSON.stringify({ tag_name: "v999.0.0" }));
  assert.equal(drifted.status, 1);
  assert.match(drifted.stdout, /v999\.0\.0.*Bump latestCliRelease\.version/);
  for (const unreadable of ["", "{}"]) {
    const result = run(unreadable);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /Could not read the latest hypertask-ai\/cli release/);
  }
});

test("the verifier holds a merge until the trusted parity check is green", async () => {
  const { REQUIRED_CI_CONTEXTS, emptyPlanGate } = await import(
    "../scripts/pstack-verifier.mjs"
  );
  assert.ok(REQUIRED_CI_CONTEXTS.includes("parity-contract-trusted"));
  const gateWithParity = (conclusion) =>
    emptyPlanGate({
      runs: REQUIRED_CI_CONTEXTS.map((name) => ({
        name,
        conclusion: name === "parity-contract-trusted" ? conclusion : "success",
      })),
      statuses: [],
    });
  assert.deepEqual(gateWithParity("success"), {
    checksPassed: true,
    checksPending: false,
    failed: false,
  });
  assert.deepEqual(gateWithParity("failure"), {
    checksPassed: false,
    checksPending: false,
    failed: true,
  });
  assert.deepEqual(gateWithParity(null), {
    checksPassed: false,
    checksPending: true,
    failed: false,
  });
});

test("a CLI bump passes with its registered commands pending and fails with an unregistered one", (t) => {
  const root = path.resolve(__dirname, "..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "parity-cli-bump-"));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  fs.symlinkSync(path.join(root, "src"), path.join(temporary, "src"));
  fs.mkdirSync(path.join(temporary, "config/parity"), { recursive: true });
  fs.mkdirSync(path.join(temporary, "docs"));

  const readConfig = (name) =>
    JSON.parse(fs.readFileSync(path.join(root, "config/parity", name), "utf8"));
  const contract = readConfig("contract.json");
  const webhooks = contract.jobs.find((job) => job.id === "webhooks.manage");
  webhooks.matches.cli = [...(webhooks.matches.cli ?? []), "^webhooks future$"];
  if (webhooks.exclusions) delete webhooks.exclusions.cli;
  webhooks.planned = {
    ...(webhooks.planned ?? {}),
    cli: {
      issue: "https://app.hypertask.ai/detail/project-15/5361",
      expires: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10),
      entries: ["webhooks future"],
    },
  };
  fs.writeFileSync(
    path.join(temporary, "config/parity/contract.json"),
    JSON.stringify(contract),
  );

  const shipped = readConfig("generated-inventory.json").surfaces.cli;
  const run = (commands, ...flags) => {
    const capabilities = path.join(temporary, "capabilities.json");
    fs.writeFileSync(
      capabilities,
      JSON.stringify({ commands: commands.map((name) => ({ name })) }),
    );
    return spawnSync(
      process.execPath,
      [
        "scripts/parity-contract.mjs",
        "--root",
        temporary,
        "--cli-capabilities",
        capabilities,
        ...flags,
      ],
      { cwd: root, encoding: "utf8" },
    );
  };
  const written = run(shipped, "--write");
  assert.equal(written.status, 0, `${written.stdout}\n${written.stderr}`);

  const bumped = [...shipped, "webhooks future"];
  const pending = run(bumped, "--check", "--allow-pending-cli-transition");
  assert.equal(pending.status, 0, `${pending.stdout}\n${pending.stderr}`);

  const strict = run(bumped, "--check");
  assert.notEqual(strict.status, 0);
  assert.match(strict.stderr, /planned entries are implemented; remove the transition/);

  const unregistered = run(
    [...bumped, "unregistered command"],
    "--check",
    "--allow-pending-cli-transition",
  );
  assert.notEqual(unregistered.status, 0);
  assert.match(unregistered.stderr, /cli: unregistered command matched 0 jobs/);
});

function assertBinaryPinsMatchLatestRelease(root, latestVersion) {
  const readJobs = (relative) =>
    yaml.load(fs.readFileSync(path.join(root, relative), "utf8")).jobs;
  const ciJobs = readJobs(".github/workflows/ci-tests.yml");
  const trustedJobs = readJobs(".github/workflows/parity-contract-trusted.yml");
  const smokePin = ciJobs["browser-smoke-desktop"].steps.find(
    (step) => step.name === "Download checksum-verified pinned native CLI",
  ).env;
  const pins = {
    "browser-smoke-desktop": smokePin,
    "production-cli-parity": ciJobs["production-cli-parity"].env,
    "parity-contract-trusted": trustedJobs["parity-contract-trusted"].env,
  };
  for (const [jobName, env] of Object.entries(pins)) {
    assert.equal(
      env.TRUSTED_CLI_BINARY_VERSION,
      latestVersion,
      `${jobName} must run latestCliRelease.version from config/parity/contract.json`,
    );
    assert.equal(
      env.TRUSTED_CLI_BINARY_SHA256,
      smokePin.TRUSTED_CLI_BINARY_SHA256,
      `${jobName} must verify the pinned Linux x86_64 SHA-256`,
    );
  }
}

function assertNativeBinaryVerified(logicalCommands, label) {
  const download = logicalCommands.findIndex((line) =>
    line.includes("releases/download/"),
  );
  const verify = logicalCommands.findIndex((line) =>
    line.includes(
      '"$TRUSTED_CLI_BINARY_SHA256  $CLI_BINARY" | sha256sum --check',
    ),
  );
  const execution = logicalCommands.findIndex((line) =>
    line.includes('"$CLI_BINARY" capabilities'),
  );
  assert.ok(download >= 0 && download < verify && verify < execution, label);
  assert.equal(
    logicalCommands[download],
    'curl --fail --location --silent --show-error --retry 4 --retry-delay 2 --retry-all-errors "https://github.com/hypertask-ai/cli/releases/download/v${TRUSTED_CLI_BINARY_VERSION}/hypertask-linux-x86_64" --output "$CLI_BINARY"',
    label,
  );
  assert.equal(
    logicalCommands[verify],
    'if ! echo "$TRUSTED_CLI_BINARY_SHA256  $CLI_BINARY" | sha256sum --check; then',
    label,
  );
  assert.equal(logicalCommands[verify + 1], "exit 1", label);
  assert.equal(logicalCommands[verify + 2], "fi", label);
  assert.equal(logicalCommands[verify + 3], 'chmod 755 "$CLI_BINARY"', label);
}

test("trusted validation permits only the CLI package selected by the trusted runner", () => {
  const root = path.resolve(__dirname, "..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "parity-cli-version-"));
  const contract = JSON.parse(
    fs.readFileSync(path.join(root, "config/parity/contract.json"), "utf8"),
  );
  contract.cliPackage.version = "99.0.0";
  const candidateContract = path.join(temporary, "contract.json");
  fs.writeFileSync(candidateContract, JSON.stringify(contract));

  const allowed = spawnSync(
    process.execPath,
    [
      "scripts/parity-contract.mjs",
      "--validate-only",
      "--contract",
      "config/parity/contract.json",
      "--baseline",
      "config/parity/generated-inventory.json",
      "--candidate-contract",
      candidateContract,
      "--trusted-cli-package",
      contract.cliPackage.name,
      "--trusted-cli-version",
      contract.cliPackage.version,
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(allowed.status, 0, `${allowed.stdout}\n${allowed.stderr}`);

  const rejected = spawnSync(
    process.execPath,
    [
      "scripts/parity-contract.mjs",
      "--validate-only",
      "--contract",
      "config/parity/contract.json",
      "--baseline",
      "config/parity/generated-inventory.json",
      "--candidate-contract",
      candidateContract,
      "--trusted-cli-package",
      contract.cliPackage.name,
      "--trusted-cli-version",
      "98.0.0",
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /CLI package must match the trusted runner/);
});

test("trusted validation permits date-only renewals from seven days before expiry and rejects every other change", () => {
  const root = path.resolve(__dirname, "..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "parity-renewal-"));
  const dayFromNow = (offset) =>
    new Date(Date.now() + offset * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
  const expired = dayFromNow(-1);
  const renewed = dayFromNow(20);
  const alternate = dayFromNow(21);
  const beyondLimit = dayFromNow(45);
  const setAllExpiry = (contract, expires) => {
    for (const job of contract.jobs) {
      for (const transition of Object.values(job.planned ?? {})) {
        transition.expires = expires;
      }
    }
    return contract;
  };
  const plannedTransition = (contract, jobId, surface) =>
    contract.jobs.find((job) => job.id === jobId).planned[surface];
  const run = (trusted, candidate) => {
    const trustedPath = path.join(temporary, "trusted.json");
    const candidatePath = path.join(temporary, "candidate.json");
    fs.writeFileSync(trustedPath, JSON.stringify(trusted));
    fs.writeFileSync(candidatePath, JSON.stringify(candidate));
    return spawnSync(
      process.execPath,
      [
        "scripts/parity-contract.mjs",
        "--validate-only",
        "--contract",
        trustedPath,
        "--baseline",
        "config/parity/generated-inventory.json",
        "--candidate-contract",
        candidatePath,
      ],
      { cwd: root, encoding: "utf8" },
    );
  };
  const rejected = (result, pattern) => {
    assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stderr, pattern);
  };

  const contract = JSON.parse(
    fs.readFileSync(path.join(root, "config/parity/contract.json"), "utf8"),
  );
  const expiredContract = setAllExpiry(structuredClone(contract), expired);
  const renewedContract = setAllExpiry(structuredClone(expiredContract), renewed);

  const accepted = run(expiredContract, renewedContract);
  assert.equal(accepted.status, 0, `${accepted.stdout}\n${accepted.stderr}`);

  rejected(
    run(expiredContract, structuredClone(expiredContract)),
    /planned transition expired on/,
  );

  rejected(
    run(
      expiredContract,
      setAllExpiry(structuredClone(expiredContract), beyondLimit),
    ),
    /planned transition exceeds the 30-day limit/,
  );

  const changedIssue = structuredClone(renewedContract);
  plannedTransition(changedIssue, "boards.structure", "mcp").issue =
    "https://app.hypertask.ai/detail/project-15/9999";
  rejected(
    run(expiredContract, changedIssue),
    /boards\.structure: mcp transition changed before every trusted entry was implemented/,
  );

  const changedEntries = structuredClone(renewedContract);
  plannedTransition(changedEntries, "boards.structure", "cli").entries = [
    "labels update",
  ];
  rejected(
    run(expiredContract, changedEntries),
    /boards\.structure: cli transition changed before every trusted entry was implemented/,
  );

  const unexpiredContract = setAllExpiry(structuredClone(contract), renewed);
  const changedUnexpired = structuredClone(unexpiredContract);
  plannedTransition(changedUnexpired, "boards.structure", "mcp").expires = alternate;
  rejected(
    run(unexpiredContract, changedUnexpired),
    /boards\.structure: mcp transition changed before every trusted entry was implemented/,
  );

  const expiringSoon = setAllExpiry(structuredClone(contract), dayFromNow(6));
  const renewedEarly = run(expiringSoon, renewedContract);
  assert.equal(
    renewedEarly.status,
    0,
    `${renewedEarly.stdout}\n${renewedEarly.stderr}`,
  );

  rejected(
    run(setAllExpiry(structuredClone(contract), dayFromNow(8)), renewedContract),
    /boards\.structure: mcp transition changed before every trusted entry was implemented/,
  );
  rejected(
    run(expiringSoon, changedIssue),
    /boards\.structure: mcp transition changed before every trusted entry was implemented/,
  );
  rejected(
    run(expiringSoon, changedEntries),
    /boards\.structure: cli transition changed before every trusted entry was implemented/,
  );
  rejected(
    run(
      expiringSoon,
      setAllExpiry(structuredClone(contract), dayFromNow(3)),
    ),
    /boards\.structure: mcp transition changed before every trusted entry was implemented/,
  );
  rejected(
    run(
      expiringSoon,
      setAllExpiry(structuredClone(contract), beyondLimit),
    ),
    /planned transition exceeds the 30-day limit/,
  );
});
