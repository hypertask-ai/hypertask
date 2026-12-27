const RESEND_REQUEST_TIMEOUT_MS = 5000;

interface SendEmailOptions {
  to: string | string[];
  from: string;
  replyTo?: string | string[];
  subject: string;
  html?: string;
  text?: string;
  headers?: Record<string, string>;
  idempotencyKey?: string;
}

export async function sendEmail({
  to,
  from,
  replyTo,
  subject,
  html,
  text,
  headers,
  idempotencyKey,
}: SendEmailOptions) {
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        ...(idempotencyKey !== undefined ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify({
        to,
        from,
        ...(replyTo !== undefined ? { reply_to: replyTo } : {}),
        subject,
        ...(html !== undefined ? { html } : {}),
        ...(text !== undefined ? { text } : {}),
        ...(headers !== undefined ? { headers } : {}),
      }),
      signal: AbortSignal.timeout(RESEND_REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      const errorText = await response.text();
      let message = errorText;

      try {
        message = JSON.parse(errorText).message || errorText;
      } catch (error) {
        console.warn("[sendEmail] unreadable Resend error response", { errorName: error instanceof Error ? error.name : "UnknownError" });
      }

      throw new Error(`Resend API error: ${response.status} - ${message}`);
    }

    return await response.json();
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error(
        `Resend API request timed out after ${RESEND_REQUEST_TIMEOUT_MS}ms`,
      );
    }
    throw error;
  }
}
