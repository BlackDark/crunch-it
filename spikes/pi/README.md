# pi SDK spike (#16)

Evidence for the answers in `docs/pi-profile.md`. Not product code and not part of `mise run check`.

Run from the repository root after `pnpm install`:

```sh
for s in spikes/pi/q*.mjs; do node "$s"; done
```

Each script prints `PASS`/`FAIL` per check and exits non-zero on a failure. Nothing calls a real model or the public npm registry: `lib.mjs` starts an OpenAI-compatible stub and a one-package npm registry serving `fixtures/profile-pkg`. `q05-q10-offline.mjs` runs pi under Node's permission model with network denied (`--permission` without `--allow-net`) and logs every socket, DNS lookup and child process through `net-log.mjs`.
