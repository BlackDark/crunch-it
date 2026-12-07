// Preload (`node --import`) that records every outbound socket, DNS lookup and child process to
// $NET_LOG before Node's permission model (`--permission` without `--allow-net`) denies it.
import childProcess from "node:child_process";
import dns from "node:dns";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

const log = (kind, detail) =>
  appendFileSync(process.env.NET_LOG, `${JSON.stringify({ kind, detail })}\n`);

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options =
    typeof first === "object" ? first : { port: first, host: args[1] };
  log(
    "connect",
    options.path ?? `${options.host ?? "localhost"}:${options.port}`,
  );
  return connect.apply(this, args);
};
for (const target of [dns, dns.promises]) {
  const lookup = target.lookup;
  target.lookup = function (host, ...rest) {
    log("dns", host);
    return lookup.call(this, host, ...rest);
  };
}
for (const name of [
  "spawn",
  "spawnSync",
  "execFile",
  "execFileSync",
  "exec",
  "execSync",
  "fork",
]) {
  const original = childProcess[name];
  childProcess[name] = function (command, args, ...rest) {
    log("spawn", [command, ...(Array.isArray(args) ? args : [])].join(" "));
    return original.call(this, command, args, ...rest);
  };
}
syncBuiltinESMExports();
