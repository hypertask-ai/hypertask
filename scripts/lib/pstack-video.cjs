const NON_UI_TEST = /(?:^|\/)(?:tests?|__tests__|specs?|fixtures|__fixtures__|__snapshots__)\/|(?:^|\/)(?:test|spec)_[^/]+$|\.(?:test|spec)\.[^/]+$/i;
const NON_UI_DATA = /\.(?:md|mdx|txt|rst|json|ya?ml|toml|lock|ini|cfg|env|map)$/i;
const UI_EXTENSIONS = /\.(?:tsx|jsx|vue|svelte|astro|css|scss|sass|less|html|htm|ejs|hbs|handlebars|pug|njk|jinja|jinja2|j2|erb|twig|liquid|mustache|tmpl|storyboard|xib|xaml)$/i;
const UI_PATH = /(?:^|\/)(?:templates|screens|res\/layout)\/|(?:^|\/)[^/]*Screen\.(?:ts|js|kt|java|swift|dart)$/i;
const ARTIFACT_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/runs\/\d+\/artifacts\/\d+$/;
const SIDES = ["before", "after"];

function cleanPath(file) {
  return String(file ?? "").trim().replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
}

function isUiFile(file) {
  const cleaned = cleanPath(file);
  if (!cleaned || NON_UI_TEST.test(cleaned)) return false;
  if (UI_EXTENSIONS.test(cleaned)) return true;
  if (NON_UI_DATA.test(cleaned)) return false;
  return UI_PATH.test(cleaned);
}

function uiFiles(files) {
  return [...new Set((Array.isArray(files) ? files : []).map(cleanPath).filter(Boolean))].filter(isUiFile).sort();
}

function filmedJourney(item) {
  return String(item?.journey ?? "").startsWith("change:") && Array.isArray(item.actions) && item.actions.some((action) => action?.op !== "api");
}

function artifactUrl(value) {
  const url = String(value ?? "").trim();
  return ARTIFACT_URL.test(url) ? url : "";
}

function readVideos(value) {
  return Object.fromEntries(SIDES.map((side) => [side, artifactUrl(value?.[side])]));
}

function missingSides(videos) {
  return SIDES.filter((side) => !videos?.[side]);
}

function videoGate(result, videos) {
  if (!videos || !["PASS", "PASS+NOTES"].includes(result?.verdict)) return result;
  const missing = missingSides(videos);
  if (!missing.length) return result;
  const note = `the ${missing.join(" and ")} video was not recorded`;
  return { ...result, verdict: "PASS+NOTES", notes: [note, String(result.notes ?? "").trim()].filter(Boolean).join(" ") };
}

function videoLines(videos) {
  if (!videos) return "";
  return SIDES.map((side) => `${side === "before" ? "Before" : "After"} video: ${videos[side] || "not recorded."}`).join("\n");
}

module.exports = { isUiFile, uiFiles, filmedJourney, artifactUrl, readVideos, videoGate, videoLines };
