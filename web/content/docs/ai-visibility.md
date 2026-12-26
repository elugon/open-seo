---
title: "AI Visibility"
description: "Research prompts, compare AI answers, and track brand mentions and citations."
---

AI Visibility helps you choose questions to track and see whether AI answers mention your brand, cite your website, or include competitors.

## Set up your project

Add your website, then complete the setup shown on the AI visibility pages. Research fills missing project context and generates keywords; existing context and competitors are preserved. Generating keywords does not automatically run paid prompt research for each one.

## Research, explore, and track

- **Prompt Research:** analyze a keyword to find the questions people ask about it, with ChatGPT's answers and cited sources. Research currently covers US English. The questions come from DataForSEO's dataset, built mostly from Google "People also ask" questions; they are not logged ChatGPT prompts, and OpenSEO does not estimate how often they are asked in AI. The Relevant keywords list is yours to change: select **Edit** to add, reword, or remove keywords. Topics you track stay on the list.
- **Prompt Explorer:** try one prompt in ChatGPT, or add Claude, Gemini, and Perplexity to compare answers and available citations. These are API model answers and can differ from consumer-site answers collected by tracking.
- **Prompt Tracking:** save exact questions under topics, select engines and a market, then run a check or choose daily, weekly, three-times-monthly, or monthly tracking. Choose **Three times a month** to run on the 1st, 11th, and 21st in UTC. This option starts at the next scheduled time. Editing a question's wording starts a new question, so earlier answers keep the wording they were collected for. ChatGPT and Gemini are selected by default; Google AI Overviews, Google AI Mode, Claude, and Perplexity are also supported.
- **Competitors and Citations:** open these tabs in Prompt Tracking to review saved brand mentions, competitor appearances, and cited pages. Competitors come from shared Project context. Your brand counts as mentioned when its name or domain appears in an answer, and as cited when the answer links to your site. A Google AI Mode answer is saved with its product cards, so the product name and store on a card count too, and a site it links to in its text counts as cited. The name comes from **Brand name** in project context, or from the project name when that's blank, so you can name a project anything. A project still named "Default" goes by its domain, so `acme.com` and "Acme" both count. A new brand name applies from the next check. A failed check is not evidence that your brand was absent.

The trend chart includes manual and scheduled checks, using the latest finished run per day. Review and export saved results without using credits.

## Experiments and saved explanations

Schedules, initial checks and ordinary **Run now** checks collect the selected tracking engines. They no longer add OpenRouter conversations, even if a previous version saved both API settings. Gemini API is available for historical reads only.

Where supported, enable permission for manual OpenAI experiments and review the limit first. Choose the active prompts and explicitly select the experiment for that check. It collects the regular live answers again and adds a separate OpenAI answer and follow-up for each prompt. The estimate includes a search allowance. Actual charges can exceed that allowance. The experiment leaves the schedule and its monthly cost unchanged.

With MCP, pass the same `promptIds` and `experiment: "openai_api"` to `estimate_ai_visibility_cost` and `run_ai_visibility_check` after reviewing the estimate. For an experiment, copy `experimentRevision` from the estimate to the check. If the market, prompts or engines change, review a new estimate. Pass the approved `runNowCostUsd` as `maxCostUsd`. Omit `experiment` for ordinary tracking.

You can still read previous explanations by date and provider. An explanation describes the API's own earlier answer. It cannot establish why a separate web answer omitted a product. In **Sources**, distinguish the original citations from other retrieved pages and derived queries.

## Credits and cost

Prompt research costs about $0.25 in credits per keyword. Explorer charges actual usage for uncached answers. Tracking shows a cost estimate before a check or schedule is started and bills each check as it collects answers. Run now collects live answers, which usually arrive within a minute and cost more per answer than scheduled checks. Checks stop when your credits run out.

Tracking collects ChatGPT and Gemini answers from their consumer sites. Claude and Perplexity have no consumer-site collection, so every check, scheduled or Run now, asks their model API at live API pricing, which costs more per answer.

On hosted OpenSEO, Prompt Research and Prompt Explorer require the paid plan; prompt tracking only needs credits. Setup research uses available credits and is billed after completion.

Self-hosted users pay providers directly: set `DATAFORSEO_API_KEY` for research and answer collection, and `OPENROUTER_API_KEY` for setup research, Prompt Research, and generated prompt suggestions. See the [self-hosting guides](/docs/self-hosting).

## Use your assistant

Connect [OpenSEO MCP](/docs/mcp) to research prompts, configure tracking and read saved results from your assistant. For a one-off answer, ask the assistant to use `explore_prompt`; it defaults to ChatGPT.

Use [AI Prompt Research](/docs/skills/ai-prompt-research) to find questions before tracking, or [AI Visibility Audit](/docs/skills/ai-visibility-audit) to investigate improvements using answers and cited pages.
