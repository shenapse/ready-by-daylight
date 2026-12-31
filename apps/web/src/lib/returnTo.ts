/** The pages the API returns a login or a Discord re-confirmation to; it refuses the whole login for any other. Keep in step with `RETURN_TO` in `apps/api/src/routes/auth.ts`. */
const RETURN_TO =
  /^\/(|admin|editor|oauth\/consent|organizer|privacy|sandbox|terms|try|rules(?:\/[A-Za-z0-9_-]{1,128}\/[A-Za-z0-9_-]{1,128})?|workspace(?:\/[A-Za-z0-9-]{1,64}(?:\/preview)?|\/invite\/[A-Za-z0-9_-]{1,128})?|preview\/[A-Za-z0-9_-]{1,128}|gallery\/[A-Za-z0-9_-]{1,128}|watch(?:\/[A-Za-z0-9_-]{1,128}|\/invite\/[A-Za-z0-9_-]{1,128})?|e\/[A-Za-z0-9_-]{1,64}(?:\/craft)?)(\?[A-Za-z0-9\-._~%=&+]*)?$/;

const MAX_LENGTH = 3000;

/** The address a login or re-confirmation on this page returns to, or `undefined` where the API only offers its own default. */
export function loginReturnTo({ pathname, search }: { pathname: string; search: string }): string | undefined {
  const query = search.slice(1).replace(/[^A-Za-z0-9\-._~%=&+]/gu, encodeURIComponent);
  const address = query ? `${pathname}?${query}` : pathname;
  return address.length <= MAX_LENGTH && RETURN_TO.test(address) ? address : undefined;
}
