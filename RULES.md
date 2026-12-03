# Dashboard Rules

## AI roles

**External AI (Claude / human-driven sessions)** is the only one allowed to:
- Make code changes
- Add, remove, or modify jobs, rules, or matching logic
- Test changes
- Deploy or update the site/engine

**OpenRouter AI** (the models called from the engine) is only for runtime functionality:
- News ranking and summaries
- Media summaries and issues briefs
- Parliament paper extraction and classification
- For You matching and personalised sections
- Polling / judgement calls
- Reply emails

OpenRouter models must never be used to generate, review, or apply code changes.

## Current model split (engine)
- Smart jobs (judgement / harder analysis): Claude Sonnet 5.5
- Cheap jobs (extraction, ranking, short summaries): DeepSeek V4.1 Flash or cheaper
- Fallback when OpenRouter is unavailable: Groq free models

These rules keep the AI budget on running the dashboard, not on building or testing it.

## Design / UI consistency

All pages (main dashboard, parliament paper viewer, any see-more or detail pages) must use the same fonts as the main page:
- Body text: Inter (with system fallbacks)
- Headings and UI labels: Inter Tight

Load them via the same Google Fonts link used on the main page. Do not introduce system-only fonts or other typefaces on secondary pages.
