import { validationError } from '../utils/errors.js';

/**
 * Validate req.body / req.query / req.params with zod schemas.
 * Parsed (coerced, defaulted) values are placed on req.valid.{body,query,params}.
 * Failures become 400 { error: 'VALIDATION_ERROR', message, details: [{ path, message }] }.
 *
 *   router.post('/x', validate({ body: schema }), handler)
 */
export function validate(schemas) {
  return (req, res, next) => {
    req.valid = req.valid ?? {};
    const issues = [];
    for (const part of ['params', 'query', 'body']) {
      if (!schemas[part]) continue;
      const result = schemas[part].safeParse(req[part] ?? {});
      if (result.success) {
        req.valid[part] = result.data;
      } else {
        for (const i of result.error.issues) {
          issues.push({ path: [part, ...i.path].join('.'), message: i.message });
        }
      }
    }
    if (issues.length) return next(validationError(issues));
    return next();
  };
}
