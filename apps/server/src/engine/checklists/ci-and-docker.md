Check CI workflows, Dockerfiles, and compose files for:
- Supply chain & permissions: unpinned actions/base images, overly broad workflow `permissions`, secret leakage in build args/layers, or running containers as `root`.
- Script safety: untrusted PR inputs interpolated into `run:` shell commands, or `&&` chains masking exit codes under `bash -e`.
- Multi-arch & caching: native binaries installed on `$BUILDPLATFORM` copied to target arch, or missing lockfile-keyed caches.
