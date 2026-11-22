/** Always loopback. BIND_HOST is ignored, including 0.0.0.0. */
export function resolveBindHost(env: Record<string, string | undefined>): string {
  void env;
  return "127.0.0.1";
}
