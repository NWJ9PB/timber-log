# Baseplate authentication

Mounted at `modules/authentication` in Baseplate. `module.mjs` registers the guest routes. `controllers/` handles sign-in, registration, verification and password recovery; `views/` provides the guest and maintenance screens; `mail/` builds and delivers account messages.

Work in a recursive Baseplate checkout: the parent supplies the account service, SQLite store, request security, shell, and Wire Node runtime. From the parent root, run `node --test modules/authentication/tests/Unit/*.test.mjs` and `npm run test:all`. Create a branch in this repository and publish the reviewed module commit before updating its gitlink in Baseplate.
