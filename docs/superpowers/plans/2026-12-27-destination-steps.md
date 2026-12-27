# New destination screen in steps: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split the "Send to apps → New/Edit destination" form into 3 steps with a step bar and Back/Next.

**Architecture:** Page-only change in `public/home.html`. The existing `<form id="destform">` keeps every field and id; its sections are grouped into three `<div class="dstep" data-step="1|2|3">` blocks, and a small `destStep(n)` function shows one block at a time. Saving, checking, preview and delete code stay as they are.

**Tech Stack:** Plain HTML/CSS/JS in one file; headless Edge for screenshots.

**Spec:** `docs/superpowers/specs/2026-12-27-destination-steps-design.md`

## Global Constraints

- No server change. Field ids, `destBody()`, `saveDest()` and the API calls stay unchanged.
- Step names, exactly: **1 Connect · 2 What to send · 3 Files**.
- Match the page's existing purple style (`--p1`, `--p2`, `.btn`, `.panel`).

## Review Focus

- Pressing Enter in a step-1 box must go to the next step, not save half a destination.
- Save on step 3 must not be blocked by a browser "required" bubble on a hidden step-1 box (Next already checked it).
- Opening "Edit" on a saved destination, then "+ New destination", must start on step 1 with empty boxes.
- The result box (`#dresult`) from Check/Preview must stay visible on step 3 and hide when the step changes.
- On a narrow screen (≤600px) the step bar must fit on one line or wrap cleanly.

---

### Task 1: Steps for the destination form

**Files:**
- Modify: `public/home.html` (CSS near line 448 `.grid2`; markup lines 656–700 `#destform`; script lines 1908–1935 `editDest` and the form submit)

**Interfaces:**
- Produces: `destStep(n: 1|2|3): void` shows step n, lights the bar, sets the buttons; `destStepOk(n): boolean` checks step n's required boxes (n=1: `#dname`, `#durl`; n=2: `#dsample`) with `reportValidity()` and returns false on the first empty one.

- [ ] **Step 1: Markup.** Under the `← All destinations` line add `<ol class="dsteps" id="dsteps">` with three `<li><button type="button" data-go="1|2|3">` items labelled `1 Connect`, `2 What to send`, `3 Files`. Wrap the first panel (Name/Endpoint/Key) in `data-step="1"`, the groups and Sample/Instructions panels in `data-step="2"`, the Files panel in `data-step="3"`. Put the existing bottom button line after the steps and add `#dprev` (`← Back`) and `#dnext` (`Next →`) buttons to it. The On/Off switch stays in the top line.

- [ ] **Step 2: CSS.** `.dsteps` is a row of three pill buttons with numbers; the current one gets the `--p1`→`--p2` gradient, done ones a soft purple, later ones muted. `.dstep[hidden]` is `display:none`.

- [ ] **Step 3: Script.** Add `destStep` and `destStepOk`. Button rules: Back hidden on step 1; Next hidden on step 3; Check connection and Preview only on step 3; Save on step 3, and on every step when editing (`dcur` set); Delete only when editing. A bar button goes to its step only if it is earlier, or every step before it passes `destStepOk`. Changing step hides `#dresult`. `editDest()` ends with `destStep(1)`. In the form `onsubmit`, if not on step 3 and not editing, run `destStepOk` for the current step and go to the next step instead of saving. When saving, check steps 1 and 2 first and jump to the first failing one. Use `novalidate` on the form so hidden `required` boxes don't block it.

- [ ] **Step 4: Verify.** Run `npm test`: all tests pass (no page tests exist; this checks nothing else broke). Take headless Edge screenshots of steps 1, 2 and 3 (copy `home.html` to the scratchpad, open the sheet and call `destStep(n)` from an injected script), and look at each one, including a 500px-wide shot of step 1.

- [ ] **Step 5: Commit.**

```bash
git add public/home.html docs/superpowers/specs/2026-12-27-destination-steps-design.md docs/superpowers/plans/2026-12-27-destination-steps.md
git commit -m "Send to apps: new destination in three steps"
```
