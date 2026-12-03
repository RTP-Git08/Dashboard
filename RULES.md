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

All pages (main dashboard, See more sheets, detail pages, parliament paper viewer) must use the same fonts as the main page:
- Body text: Inter (with system fallbacks)
- Headings, UI labels, and news headlines (including the broadsheet/SMH-style front page and outlet stories): Inter Tight

Do not use Georgia, Times, or any other serif for the news section or See more views. Load fonts via the same Google Fonts link used on the main page.

## Weather

Weather must always be for the user's current location:
- Prefer live browser geolocation (navigator.geolocation)
- Fall back to the last known location stored in localStorage (dd-ll)
- Never hardcode Sydney or an edition location as the permanent weather source
- The weather tile, mini weather, and related alerts must reflect the coordinates returned by geolocation or last-known position
