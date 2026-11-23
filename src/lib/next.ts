/** A same-origin path to continue to after sign-in; anything else falls back to /spaces. */
export function safeNext(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/spaces";
  return value;
}
