# Baseplate administration

Private feature repository mounted at `modules/administration` in Baseplate. `module.mjs` registers its routes and access policies. The components and views render the admin console; the models, services, branding migrations, HTTP controller, and browser assets implement it.

Develop inside an initialized Baseplate checkout. The parent supplies Wire Node, the authenticated request context, the shared SQLite connection and migration runner, the public asset URL contract, and the page shell. This module is not a standalone server.

From the Baseplate root, run `node --test modules/administration/tests/Unit/*.test.mjs` for focused tests and `npm run test:all` for integration and browser coverage. Create a branch in this repository and publish the reviewed commit before updating the `modules/administration` pin in Baseplate.
