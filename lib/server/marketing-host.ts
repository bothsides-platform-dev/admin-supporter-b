/** True only for requests server.mjs makes on its own listener for the marketing workspace. */
export function fromMarketingHost(request: Request): boolean {
  const expected = process.env.ADMIN_MARKETING_INTERNAL_TOKEN;
  return !!expected && request.headers.get('x-admin-marketing-token') === expected;
}
