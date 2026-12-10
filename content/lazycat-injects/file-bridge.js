const bridgePrefix = "/__lazycat_file_bridge";
const requestHost = String(ctx.request.host || "")
  .split(":")[0]
  .toLowerCase();
const firstDot = requestHost.indexOf(".");
const method = String(ctx.request.method || "").toUpperCase();

if (
  firstDot <= 0 ||
  !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.){2,}heiyu\.space$/.test(requestHost) ||
  !["GET", "HEAD", "PUT"].includes(method)
) {
  ctx.response.send(
    ["GET", "HEAD", "PUT"].includes(method) ? 400 : 405,
    "Invalid LazyCat file bridge request",
  );
  return;
}

const boxDomain = requestHost.slice(firstDot + 1);
const fileOrigin = "https://file." + boxDomain;
// Restrict the derived target even when a proxy passes an encoded path.
const requestPath = String(ctx.request.path || "");
const suffix = requestPath.slice(bridgePrefix.length);
if (!requestPath.startsWith(bridgePrefix + "/") || suffix.includes("//")) {
  ctx.response.send(400, "Invalid file path");
  return;
}
for (const part of suffix.split("/")) {
  let decoded;
  try { decoded = decodeURIComponent(part); }
  catch { ctx.response.send(400, "Invalid file path"); return; }
  if (decoded === "." || decoded === ".." || /[\/\\?#\x00-\x1f\x7f]|%[0-9a-f]{2}/i.test(decoded)) {
    ctx.response.send(400, "Invalid file path");
    return;
  }
}
const targetPath = "/files/home" + suffix;

ctx.headers.del("Origin");
ctx.headers.del("Referer");
ctx.proxy.to(fileOrigin, {
  path: targetPath,
  query: ctx.request.raw_query,
  use_target_host: true,
  timeout_ms: 120000,
  on_fail: "error",
});
