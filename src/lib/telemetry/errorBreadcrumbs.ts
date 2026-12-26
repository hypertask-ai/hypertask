export const MAX_ERROR_BREADCRUMBS = 5;

const breadcrumbs: string[] = [];
const INTERACTIVE_TAGS = new Set(["button", "a", "form", "input", "select", "textarea"]);
const INTERACTIVE_ROLES = new Set(["button", "link", "menuitem", "tab", "switch", "checkbox"]);

const STATIC_ROUTE_SEGMENTS = new Set([
  "account", "admin", "agent", "agents", "api", "archive", "auth",
  "automations", "billing", "board", "boards", "calendar", "chat",
  "create", "detail", "docs", "edit", "flags", "help", "home",
  "inbox", "integrations", "invite", "kanban", "list", "login",
  "members", "my-tasks", "new", "notifications", "onboarding",
  "pricing", "profile", "project", "projects", "reports",
  "reset-password", "search", "security", "settings", "share",
  "signup", "skills", "table", "task", "tasks", "team", "teams",
  "time", "trash", "verify", "wiki", "workspace",
]);

export function maskRoutePath(pathname: string): string {
  return pathname.split(/[?#]/, 1)[0].split("/").map((segment) =>
    !segment || STATIC_ROUTE_SEGMENTS.has(segment.toLowerCase()) ? segment.toLowerCase() : ":id",
  ).join("/").slice(0, 120);
}

export function describeInteractiveTarget(target: unknown): string | null {
  try {
    for (let depth = 0; depth <= 4 && target && typeof target === "object"; depth++) {
      const element = target as {
        tagName?: unknown;
        getAttribute?: (name: string) => unknown;
        parentElement?: unknown;
      };
      if (typeof element.tagName === "string" && typeof element.getAttribute === "function") {
        const tag = element.tagName.toLowerCase();
        const role = element.getAttribute("role");
        const safeRole = typeof role === "string" && INTERACTIVE_ROLES.has(role);
        if (/^[a-z][a-z0-9-]*$/.test(tag) && (INTERACTIVE_TAGS.has(tag) || safeRole)) {
          const testId = element.getAttribute("data-testid");
          if (typeof testId === "string" && /^[a-zA-Z0-9_-]{1,40}$/.test(testId)) {
            return `${tag}[data-testid=${testId}]`;
          }
          return safeRole ? `${tag}[role=${role}]` : tag;
        }
      }
      target = element.parentElement;
    }
  } catch (error) {
    console.warn("[telemetry/errorBreadcrumbs] Could not describe the interactive target", error instanceof Error ? error.message : String(error));
  }
  return null;
}

export function recordErrorBreadcrumb(entry: string): void {
  const normalized = entry.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!normalized || breadcrumbs.at(-1) === normalized) return;
  breadcrumbs.push(normalized);
  if (breadcrumbs.length > MAX_ERROR_BREADCRUMBS) breadcrumbs.shift();
}

export function getErrorBreadcrumbs(): string[] {
  return [...breadcrumbs];
}

export function formatErrorBreadcrumbs(): string {
  return breadcrumbs.join(" > ").slice(0, 450);
}

export function clearErrorBreadcrumbs(): void {
  breadcrumbs.length = 0;
}

export function installErrorBreadcrumbs(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  const onRoute = () => recordErrorBreadcrumb(`route:${maskRoutePath(window.location.pathname)}`);
  const onClick = (event: Event) => {
    const descriptor = describeInteractiveTarget(event.target);
    if (descriptor) recordErrorBreadcrumb(`click:${descriptor}`);
  };
  const onSubmit = (event: Event) => {
    recordErrorBreadcrumb(`submit:${describeInteractiveTarget(event.target) ?? "form"}`);
  };
  const options = { capture: true, passive: true };
  onRoute();
  document.addEventListener("click", onClick, options);
  document.addEventListener("submit", onSubmit, options);
  window.addEventListener("popstate", onRoute, options);
  return () => {
    document.removeEventListener("click", onClick, options);
    document.removeEventListener("submit", onSubmit, options);
    window.removeEventListener("popstate", onRoute, options);
  };
}
