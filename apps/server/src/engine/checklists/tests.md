Check test changes for:
- Assertions that cannot fail for a real bug (tautological mocks, asserting only on mock call counts instead of observable behaviour).
- Flakiness: fixed `sleep` waits instead of polling/events, shared mutable state or hardcoded ports across tests, or missing cleanup (`onTestFinished`).
- Missing coverage of the error/edge paths introduced by the change.
