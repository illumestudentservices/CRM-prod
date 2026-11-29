import type { ZodError } from "zod";

/**
 * Turn a Zod validation error into a clear, human message for the user.
 *
 * Routes historically returned a flat "Validation failed" (tells the user
 * nothing) or leaked Zod's own phrasing like
 * `Invalid option: expected one of "SCHOOL_VISIT"|…`. This surfaces the schema's
 * own custom message when there is one (those are already written for people —
 * "Title is required"), and otherwise builds a tidy field-based sentence.
 */

function prettyField(path: ReadonlyArray<PropertyKey>): string {
  const last = [...path].reverse().find((p): p is string => typeof p === "string");
  if (!last) return "";
  return last
    .replace(/Id$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
}

// Zod's built-in phrasings — correct, but not what we want to show a person.
const ZOD_DEFAULT = /^(Required|Invalid input|Invalid option|Invalid enum|Invalid literal|Invalid date|Invalid|Expected|Unrecognized|Too small|Too big|Number must|String must|expected )/i;

export function zodErrorMessage(
  error: ZodError,
  fallback = "Please check the form and fill in the required fields.",
): string {
  const issue = error?.issues?.[0];
  if (!issue) return fallback;

  const message = (issue.message ?? "").trim();
  // A message the schema author wrote (e.g. "Title is required") is already
  // friendly — show it as-is.
  if (message && !ZOD_DEFAULT.test(message)) return message;

  const field = prettyField(issue.path ?? []);
  if (field) {
    const missing = issue.code === "invalid_type" || /required|received undefined/i.test(message);
    return missing ? `Please enter the ${field}.` : `Please enter a valid ${field}.`;
  }
  return fallback;
}
