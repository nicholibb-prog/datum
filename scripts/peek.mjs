import { chromium } from "playwright";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
const body = gzipSync(Buffer.from("<!DOCTYPE html><html><head></head><body><h1>port-test</h1><script>document.title='ran-port-test'</script></body></html>"));
const mk = (port) => createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Vary: "Accept-Encoding", "Content-Encoding": "gzip", "Content-Length": String(body.length) });
  res.end(body);
}).listen(port, "127.0.0.1");
const s1 = mk(43124);
await new Promise((r) => s1.on("listening", r));
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
for (const port of [43124]) {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
  console.log(port, JSON.stringify(await page.evaluate(() => document.documentElement.outerHTML.slice(0, 50))));
  await page.close();
}
await browser.close();
s1.close();
