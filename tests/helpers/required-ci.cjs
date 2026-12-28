const STATUS_ONLY = new Set(["pr-title"]);

function requiredCi(contexts, conclusions = {}) {
  const reported = contexts
    .map((name) => ({ name, conclusion: name in conclusions ? conclusions[name] : "success" }))
    .filter(({ conclusion }) => conclusion !== "missing");
  return {
    runs: reported.filter(({ name }) => !STATUS_ONLY.has(name)),
    statuses: reported
      .filter(({ name }) => STATUS_ONLY.has(name))
      .map(({ name, conclusion }) => ({ context: name, state: conclusion ?? "pending" })),
  };
}

function ciReply(url, commitPath, { runs, statuses }) {
  if (String(url).startsWith(`${commitPath}/check-runs?`)) return JSON.stringify({ total_count: runs.length, check_runs: runs });
  if (url === `${commitPath}/status`) return JSON.stringify({ statuses });
  return null;
}

module.exports = { ciReply, requiredCi };
