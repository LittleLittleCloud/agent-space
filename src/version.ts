/**
 * The running version, for the page footer. It comes from APP_VERSION, which is
 * fixed for a deployment, so keeping it in module state is safe across requests.
 */
let current = "dev";

export function setAppVersion(version: string | undefined) {
  current = version?.trim() || "dev";
}

export function appVersion(): string {
  return current;
}
