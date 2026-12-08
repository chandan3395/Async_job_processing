// Do not print driver messages/details: they may contain SQL or connection secrets.
export function databaseErrorCode(error) {
  return typeof error?.code === 'string' && /^[A-Z0-9_]{5,30}$/.test(error.code)
    ? error.code
    : 'UNKNOWN';
}
