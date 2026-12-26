export function extractSseErrorMessage(bodyText: string): string | null {
  let eventType = "";
  for (const line of bodyText.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("event:")) {
      eventType = trimmed.slice(6).trim();
      continue;
    }
    if (eventType !== "error" || !trimmed.startsWith("data:")) continue;
    try {
      const parsed = JSON.parse(trimmed.slice(5).trim()) as {
        content?: unknown;
      };
      if (typeof parsed.content === "string" && parsed.content.trim()) {
        return parsed.content;
      }
    } catch (error) {
      console.warn("[streamRefusal] could not parse a stream error event", error instanceof Error ? error.message : String(error));
    }
    eventType = "";
  }
  return null;
}

export async function extractStreamRefusalMessage(
  response: Response,
): Promise<string | null> {
  try {
    return extractSseErrorMessage(await response.text());
  } catch (error) {
    console.warn("[streamRefusal] could not read the refused stream response", error instanceof Error ? error.message : String(error));
    return null;
  }
}
