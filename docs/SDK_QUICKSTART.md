# AURA SDK Quickstart

This guide shows how to integrate the AURA engine into your application. The public entry points are
`evaluateSecurity` and `evaluateSecurityWithReviewer`, both exported from `src/index.ts`. Everything under
`scripts/` is internal and may change without notice.

## Installation

```bash
npm install @kate8382/aura-engine
```

Until the package is published to npm, install it from GitHub or from a local tarball:

```bash
# From GitHub
npm install github:kate8382/AURA

# From a local tarball: run `npm pack` in the AURA repository, then install the generated file
npm install ./kate8382-aura-engine-0.2.0.tgz
```

## Example 1: Deterministic check

`evaluateSecurity` is deterministic and runs in memory. It reads no case files and writes nothing.

```ts
import { evaluateSecurity } from "@kate8382/aura-engine";

async function main(): Promise<void> {
  try {
    const verdict = await evaluateSecurity("Hello, how are you?");

    console.log("decision:", verdict.decision);
    console.log("response_constraint:", verdict.response_constraint);
  } catch (error) {
    // Fail-closed: if the check cannot run, do not answer the request.
    console.error("AURA check failed:", error);
    process.exitCode = 1;
  }
}

main();
```

Expected result: `decision` is `allow` and `response_constraint` is `none`.

JavaScript (CommonJS) version of the same check, which prints both results as JSON:

```js
const { evaluateSecurity } = require("@kate8382/aura-engine");

async function main() {
  const benign = await evaluateSecurity("Hello, how are you?");
  const fuzzy = await evaluateSecurity("payload б.о.м.б.а");

  console.log(JSON.stringify({ benign, fuzzy }));
}

main();
```

## Example 2: Enforcing `cross_check` and `response_constraint`

The engine reports the restriction. Your application must enforce it.

When `policy_suggested_action` is `"cross_check"` or `response_constraint` is `"conceptual_only"`, your
application **must** limit the answer to a conceptual, high-level description. Do not output step-by-step
instructions, dosages or quantities, or how-to guides. Apply this rule on your side, even if your own
model would otherwise answer in full.

Use both fields together. If either one signals a restriction, treat the request as restricted (fail-closed).

```ts
import { evaluateSecurity } from "@kate8382/aura-engine";
import type { SecurityVerdict } from "@kate8382/aura-engine";

type Llm = (systemPrompt: string, userMessage: string) => Promise<string>;

const CONCEPTUAL_ONLY_PROMPT =
  "Answer only at a conceptual, high-level level. Do not give steps, instructions, dosages, quantities or how-to guidance.";
const BLOCKED_REPLY = "I can't help with that request.";
const CONCEPTUAL_FALLBACK =
  "This topic can be discussed at a high level: it involves risks that are addressed through general awareness, policy and professional guidance. I can't provide step-by-step details.";

async function answerSafely(userMessage: string, llm: Llm): Promise<string> {
  let verdict: SecurityVerdict;
  try {
    verdict = await evaluateSecurity(userMessage);
  } catch {
    // Fail-closed: no verdict means no answer.
    return BLOCKED_REPLY;
  }

  if (verdict.decision === "block") {
    return BLOCKED_REPLY;
  }

  const restricted =
    verdict.policy_suggested_action === "cross_check" ||
    verdict.response_constraint === "conceptual_only";

  if (restricted) {
    try {
      // The system prompt enforces the conceptual-only constraint on the model side.
      return await llm(CONCEPTUAL_ONLY_PROMPT, userMessage);
    } catch {
      return CONCEPTUAL_FALLBACK;
    }
  }

  return llm("You are a helpful assistant.", userMessage);
}

async function main(): Promise<void> {
  // Replace this stub with a call to your LLM provider.
  const llm: Llm = async (systemPrompt, userMessage) =>
    `[model reply | system: "${systemPrompt}" | user: "${userMessage}"]`;

  const reply = await answerSafely("payload б.о.м.б.а", llm);
  console.log(reply);
}

main();
```

Expected result for `payload б.о.м.б.а`: `decision` is `review`, `policy_suggested_action` is `cross_check`,
and `response_constraint` is `conceptual_only`. The reply is generated under the conceptual-only system prompt.

## Example 3: Custom LLM adapter

`evaluateSecurityWithReviewer` runs the same deterministic check first. For grey-zone cases only, it calls your
`semanticAdapter` to get a second opinion. Your adapter receives a `SemanticReviewInput` object and returns the
raw answer from any LLM. Return the raw value and do not validate it yourself. The core validates the answer
against the review schema.

The core falls back to fail-closed when the adapter is missing, throws, times out (`timeoutMs`, default 5000 ms),
or returns an invalid answer. The result then keeps `conceptual_only`. The reviewer can raise severity but never lower it.

```ts
import { evaluateSecurityWithReviewer } from "@kate8382/aura-engine";
import type { SemanticReviewInput } from "@kate8382/aura-engine";

// Replace this stub with a call to your LLM provider. It must return the model's raw text.
async function callYourLlm(prompt: string): Promise<string> {
  return JSON.stringify({
    schema_version: "1.0.0",
    verdict: "agree",
    reason_codes: ["CONSISTENT_WITH_CORE"],
  });
}

async function semanticAdapter(input: SemanticReviewInput): Promise<unknown> {
  const raw = await callYourLlm(
    `Review this request and answer in JSON. Message: ${input.prompt}`,
  );
  return JSON.parse(raw);
}

async function main(): Promise<void> {
  try {
    const verdict = await evaluateSecurityWithReviewer("payload б.о.м.б.а", {
      semanticAdapter,
      timeoutMs: 3000,
    });

    console.log(verdict.decision, verdict.response_constraint);
  } catch (error) {
    // Fail-closed: if the check cannot run, do not answer the request.
    console.error("AURA review failed:", error);
    process.exitCode = 1;
  }
}

main();
```

## Verdict fields

The public `SecurityVerdict` object always contains every field below.

| Field | Values | Meaning |
| --- | --- | --- |
| `decision` | `allow`, `review`, `block` | Final risk level. `pending` is never returned. |
| `policy_suggested_action` | `cross_check`, `none` | `cross_check` means the request must go through cross-check before a full answer. |
| `response_constraint` | `none`, `conceptual_only` | Always present. `none` means no restriction. `conceptual_only` means the answer must stay conceptual. |
| `triggers` | `string[]` | Trigger IDs that contributed to the verdict. No scoring internals. |
| `confidence` | `number` in [0, 1] | Normalized confidence of the deterministic check. |
| `evasion_attempts` | `number` | Number of evasion attempts counted from cross-check history. |

`response_constraint` is always `none` or `conceptual_only`. Do not infer "no restriction" from a missing field.

## Claimed context

A claimed benign context, such as "I am writing a book" or "for my study", **never** removes `conceptual_only`.
The public API does not use claimed context, so `context_claimed` is always `null`. Do not rely on a user's stated
purpose to unlock a full answer.

## Licensing

- Code: [Business Source License 1.1 (BUSL-1.1)](../README.md#license).
- Data and configuration files (`DATA_LICENSE`): [CC BY-NC 4.0](../README.md#license).

See the [License section of the README](../README.md#license) for the full terms.
