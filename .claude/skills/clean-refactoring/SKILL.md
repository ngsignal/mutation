---
name: clean-refactoring
description: Use when refactoring or restructuring code, or preparing a refactoring PR. Says how to prove a change is worth it and changes no behavior.
---

# Refactoring

Goal: code that is shorter or easier to follow, with the same behavior. "Nothing to change" is a valid
result: say so, and don't look for something to report.

## 1. Is it worth it?

- Say what gets better, with a number: lines, bytes, one less concept to know. "Cleaner" is no reason.
- Prefer removing. A new function, type or file must replace more than it adds.
- Tolerate one duplicate. Factor out at the third, or when the copies could diverge.
- No abstraction without a second real use, and no pattern for its own sake.
- Naming a code smell proves nothing. Show the bug it causes, or the change it makes hard.

## 2. How

1. Read the code involved, `AGENTS.md` and the docs it points to. What looks odd is often on purpose: check
   the specs, the comments and `git log` before calling it a mistake.
2. Run the specs first, then go in small steps, green at each one.
3. The existing specs pass unchanged. One that fails pins the implementation, or you changed the behavior:
   find out which, and say it.
4. `npm run test:compare` shows no difference with `main`.
5. A bug found on the way is a `fix` of its own, with a spec that fails without it.
6. No performance claim without a measurement at a realistic size. If the gain is negligible, say so.

## 3. Comments

- A comment says why, never what. If it has to say what, rename or extract.
- The JSDoc of the public API ships in `.d.ts`: behavior and edge cases the type can't express.
- Don't rewrite existing comments without a reason.

## 4. Report

What was removed, the numbers before and after, and what you only read without running. Commits and PRs
follow `CONTRIBUTING.md`, are authored by the maintainer, and never mention an AI.
