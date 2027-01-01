---
name: review-pr
description: Use when reviewing a pull request of this repository, or your own branch before opening one. Decides merge, rework or close from what was run, not from the description.
---

# Reviewing a pull request

A green CI with 100% coverage is where a review starts. Every step gives a fact: say what you ran, and
what you only read.

Don't review code you wrote in the same session: start a new one, with the PR number only.

## 1. Read

- The diff against its base, then `AGENTS.md`: non-goals, "Before a feature", "Promises to callers".
- A PR stacked on another one can't be judged alone. Ask for a rebase on `main`, and review the need only.

## 2. Is it needed?

For a `feat`, in this order. Stop at the first "no" and recommend closing it, or a recipe.

1. Reproduce the problem on `main` with a throwaway spec, `src/zz.spec.ts`, deleted afterwards.
2. Write the same thing as an app would, without the library. Does it really fall short?
3. Does it keep every promise? Look for the quiet ones: a write refused while `status()` says `'success'`, an
   error that says "never sent" for data that left, a slow response over a newer value.

For a `perf`, measure `main` and the PR at a size an app has, then at an extreme one. Look for the cause
of the cost before accepting a new structure: the fix may be one line.

## 3. Does it work?

1. `npm run lint && npm run typecheck && npm run test:coverage && npm run build`, then
   `npm run test:compare`. Explain every difference with `main`.
2. Inject three bugs in the new code, one at a time: drop a condition, swap an order, forget a cleanup. A bug
   no spec catches is a missing spec.
3. Try the inputs nobody lists: `NaN` keys, `reset()` while waiting, a callback that calls `mutate()`, a view
   created halfway.

## 4. Could it be smaller?

Lines added to `src/`, specs excluded: `git diff --stat main... -- src ':!*.spec.ts'`. Then, for each new type,
option, function or branch: what breaks without it? Write the shorter version if you claim there is one.

## 5. Answer

Verdict first: **merge**, **rework** or **close**, with the one reason that decides. Then the facts, in a short
table, and what you didn't check.

- Measure before you turn a PR down too: "nobody needs this" is a claim like another.
- Change the branch only when asked. Before replacing its commits, read its current head, and push with
  `--force-with-lease=<branch>:<the commit you read>`.
