import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
const body = gzipSync(Buffer.from("<!DOCTYPE html><html><head></head><body><h1>port-test</h1><script>document.title='ran-port-test'</script></body></html>"));
createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Vary: "Accept-Encoding", "Content-Encoding": "gzip", "Content-Length": String(body.length) });
  res.end(body);
}).listen(43124, "127.0.0.1", () => console.log("listening 43124"));
