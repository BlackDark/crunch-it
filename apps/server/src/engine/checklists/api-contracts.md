Check API, route, and schema changes for:
- Breaking wire changes: renamed/removed fields, narrowed types, or changed status codes without versioning or backwards-compatible defaults.
- Input validation: missing bounds/length/type checks on request params, query strings, or JSON bodies.
- Error handling: leaking internal stack traces/errors to clients, or returning 200 on failure paths.
