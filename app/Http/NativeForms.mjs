import { AuthError } from '../Services/AccountTypes.mjs';

export function confirmPassword(form) {
  if (form.password !== form.confirmation) throw new AuthError({ confirmation: 'The passwords do not match.' });
}

export function limitForm(rate, { req, res, clientAddress = req.socket.remoteAddress ?? '' }, key, limit, identity, perIdentity) {
  return rate.consume(req, res, [
    [`${key}:ip:${clientAddress}`, limit], ...(identity ? [[`${key}:subject:${identity}`, perIdentity]] : []),
  ]);
}

export function formController(web, view, processForm) {
  return {
    view,
    async submit(path, ctx) {
      const form = await web.readForm(ctx.req, ctx.session);
      try { return await processForm(path, ctx, form); }
      catch (error) {
        if (!(error instanceof AuthError)) throw error;
        return view(path, ctx, { form, fields: error.fields, status: 422 });
      }
    },
  };
}