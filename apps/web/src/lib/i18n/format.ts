/**
 * Replaces `{name}` placeholders. Unknown placeholders are left intact so a
 * missing variable is visible in QA instead of silently disappearing.
 */
export function fmt(template: string, vars: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = vars[key];
    return value === undefined ? match : String(value);
  });
}
