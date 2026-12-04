import { zstdDecompressSync } from "node:zlib";
import {
  decodeGoalSdkBytes,
  goalSdkJson,
  sdkFields,
  validateGoalSdkLimits,
  validateGoalSdkRequest,
  validateGoalSdkWire,
} from "./goal-execution-sdk-realm.js";

function refuse(): never {
  throw new Error("GOAL_SDK_DECLARED_NUMERIC_WIRE_REFUSED");
}

/** Denial-only numeric DATA restriction. Returning void proves neither effort
 * equivalence, SDK/source custody, scientific eligibility nor paid permission.
 * Never repairs an omitted cap/temperature or applies a provider default. */
export function assertGoalSdkDeclaredNumericWireOptions(
  request: unknown,
  wire: unknown,
  limits: unknown,
): void {
  try {
    const checkedLimits = validateGoalSdkLimits(limits);
    const checkedRequest = validateGoalSdkRequest(request);
    // The request validator has checked the ENTIRE descriptor graph. Retain the
    // original own numeric leaf: its JSON clone normalizes signed zero.
    const declaredTemperature = Object.getOwnPropertyDescriptor(
      sdkFields(request, ["model", "context", "options"]).options,
      "temperature",
    );
    // Own nested header/array DATA before the wire validator iterates it. This
    // is the existing bounded SDK DTO codec, not authority JSON or a raw clone.
    const checkedWire = validateGoalSdkWire(
      JSON.parse(goalSdkJson(wire)),
      checkedRequest.model,
      checkedLimits,
    );
    const bytes = decodeGoalSdkBytes(
      checkedWire.bodyBase64,
      checkedLimits.requestBytes,
    );
    let encoding: string | undefined;
    for (const [name, value] of checkedWire.headers)
      if (name === "content-encoding") encoding = value;
    if (
      encoding !== undefined &&
      encoding !== "identity" &&
      encoding !== "zstd"
    )
      refuse();
    const decoded =
      encoding === "zstd"
        ? zstdDecompressSync(bytes, {
            maxOutputLength: checkedLimits.requestBytes
          })
        : bytes;
    // Preserve a BOM so JSON.parse refuses it instead of silently stripping it.
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(decoded);
    const body: unknown = JSON.parse(text);
    goalSdkJson(body, checkedLimits.requestBytes);
    if (body === null || typeof body !== "object" || Array.isArray(body))
      refuse();

    // JSON.parse/existing codec own syntax and bounded finite DATA validation.
    // This lexical pass ONLY denies duplicate (including escaped-alias) keys;
    // JSON.parse alone would silently discard earlier fields. Quoted contents
    // are skipped, and container depth is bounded even in discarded fields.
    const containers: (Set<string> | null)[] = [];
    for (let at = 0; at < text.length; at++) {
      const unit = text[at];
      if (unit === '"') {
        const start = at++;
        while (at < text.length) {
          if (text[at] === "\\") {
            at += 2;
            continue;
          }
          if (text[at] === '"') break;
          at++;
        }
        let after = at + 1;
        while (after < text.length && /[ \t\r\n]/.test(text[after])) after++;
        if (text[after] === ":") {
          const fields = containers[containers.length - 1];
          const key: string = JSON.parse(text.slice(start, at + 1));
          if (!fields || fields.has(key)) refuse();
          fields.add(key);
        }
      } else if (unit === "{" || unit === "[") {
        if (containers.length >= 24) refuse();
        containers.push(unit === "{" ? new Set<string>() : null);
      } else if (unit === "}" || unit === "]") containers.pop();
    }

    let numeric = body;
    let capKey: string;
    switch (checkedRequest.model.api) {
      case "anthropic-messages":
        capKey = "max_tokens";
        break;
      case "openai-responses":
      case "openai-codex-responses":
        capKey = "max_output_tokens";
        break;
      case "google-generative-ai": {
        const config: unknown = Object.getOwnPropertyDescriptor(
          body,
          "generationConfig",
        )?.value;
        if (
          config === null ||
          typeof config !== "object" ||
          Array.isArray(config)
        )
          refuse();
        numeric = config;
        capKey = "maxOutputTokens";
        break;
      }
      default:
        return refuse();
    }
    const cap: unknown = Object.getOwnPropertyDescriptor(
      numeric,
      capKey,
    )?.value;
    if (
      typeof cap !== "number" ||
      !Number.isSafeInteger(cap) ||
      !Object.is(cap, checkedRequest.options.maxTokens)
    )
      refuse();
    if (declaredTemperature) {
      const temperature: unknown = Object.getOwnPropertyDescriptor(
        numeric,
        "temperature",
      )?.value;
      if (
        typeof temperature !== "number" ||
        !Number.isFinite(temperature) ||
        !Object.is(temperature, declaredTemperature.value)
      )
        refuse();
    }
  } catch {
    // No parser/URL/zstd/DTO exception, raw body, header, credential or cause may
    // escape this boundary. The helper returns no wire or diagnostic DATA.
    refuse();
  }
}
