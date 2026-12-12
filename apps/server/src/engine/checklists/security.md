Check changed code for:
- Injection: SQL (string interpolation/concatenation instead of bound parameters), shell/command (`exec`/`spawn` with unsanitised input), HTML/XSS (`innerHTML`, `dangerouslySetInnerHTML`), path traversal (`..`, symlinks, unvalidated `path.join`), and SSRF (unvalidated user URLs in `fetch`).
- Auth & authz: missing permission/role checks, IDOR (missing tenant/owner check), token/secret leaks in logs, errors, or URLs.
- Trust boundaries: untrusted user/webhook/external input validated before use; constant-time comparison for signatures/secrets.
