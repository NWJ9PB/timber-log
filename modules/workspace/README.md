# Baseplate workspace

Mounted at `modules/workspace` in Baseplate. This repository owns the dashboard and account settings: reactive profile and appearance components, native email/password/session/account-management actions, their views, and route definitions.

Develop and test inside a recursive Baseplate checkout. The parent supplies the signed component runtime, account and session services, CSRF-protected form handling, and page shell. From the parent root, run `node --test modules/workspace/tests/Unit/*.test.mjs` and `npm run test:all`. Publish the reviewed module change before updating the `modules/workspace` gitlink in Baseplate.
