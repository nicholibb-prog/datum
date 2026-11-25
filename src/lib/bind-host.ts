const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);

/** True for the names that stay on this machine without a token. */
export function isLoopbackHost(host: string): boolean {
  const trimmed = host.trim().toLowerCase();
  const bare = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  return LOOPBACK.has(bare);
}

/**
 * Default bind is 127.0.0.1. A loopback BIND_HOST is used as given.
 * Any other host is used only when DASH_TOKEN is set; otherwise the socket
 * stays on loopback. The default port is unchanged (43123 in the launcher).
 */
export function resolveBindHost(env: Record<string, string | undefined>): string {
  const requested = (env.BIND_HOST ?? "").trim();
  if (!requested) return "127.0.0.1";
  if (isLoopbackHost(requested)) return requested;
  const token = (env.DASH_TOKEN ?? "").trim();
  if (!token) return "127.0.0.1";
  return requested;
}
