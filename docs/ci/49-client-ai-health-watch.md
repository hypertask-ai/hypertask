## Client AI health watch

[Client AI health watch](../.github/workflows/client-ai-health-watch.yml) reads the
last 30 minutes of production AI outcomes from PostHog, grouped by client team,
provider and model. It reads counts and error classes only, and it calls no AI model.

It files one urgent board-15 ticket when chat fails twice with no success, or at
least three times and half of all turns. Other AI features need four failures,
because one request can record three attempts. An open ticket with the same title
stops a second one. A failed PostHog read fails the run.

Each run starts the next one after 30 minutes; the cron restarts a stopped chain.
Test offline with `node .github/scripts/client-ai-health-monitor.mjs --fixture rows.json`.
