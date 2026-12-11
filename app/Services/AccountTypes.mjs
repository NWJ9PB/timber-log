export const themes = Object.freeze(['system', 'light', 'dark']);

export class AuthError extends Error {
  constructor(fields) { super('Check the submitted details.'); this.fields = fields; }
}
