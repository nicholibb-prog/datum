/**
 * One place to read the desk address for a browser check:
 *
 *   node e2e/axe.mjs --base http://127.0.0.1:43127
 *   node e2e/axe.mjs http://127.0.0.1:43127
 *   DATUM_BASE=http://127.0.0.1:43127 node e2e/axe.mjs
 *
 * `run-all.mjs` starts a seeded desk and passes `--base` to every check.
 */
export function resolveBase(argv = process.argv.slice(2), fallback = "http://127.0.0.1:43127") {
  const at = argv.indexOf("--base");
  const flag = at >= 0 ? argv[at + 1] : undefined;
  const bare = argv.find((arg) => /^https?:\/\//.test(arg));
  return flag ?? bare ?? process.env.DATUM_BASE ?? fallback;
}
