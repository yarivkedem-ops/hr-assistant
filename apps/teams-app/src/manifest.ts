const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RULES: Readonly<Record<string, { test: (v: string) => boolean; hint: string }>> = {
  TEAMS_APP_ID: { test: (v) => GUID.test(v), hint: 'a GUID' },
  BOT_ID: { test: (v) => GUID.test(v), hint: 'the bot (Entra app) client ID, a GUID' },
  AAD_APP_CLIENT_ID: {
    test: (v) => GUID.test(v),
    hint: 'the API app registration client ID, a GUID',
  },
  API_DOMAIN: {
    test: (v) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(v),
    hint: 'a host name such as hr.example.com',
  },
  DEVELOPER_NAME: {
    test: (v) => v.length > 0 && v.length <= 32 && !/["\\<>]/.test(v),
    hint: 'up to 32 characters',
  },
  DEVELOPER_WEBSITE_URL: { test: (v) => /^https:\/\/[^\s"<>\\]+$/.test(v), hint: 'an https URL' },
  DEVELOPER_PRIVACY_URL: { test: (v) => /^https:\/\/[^\s"<>\\]+$/.test(v), hint: 'an https URL' },
  DEVELOPER_TERMS_URL: { test: (v) => /^https:\/\/[^\s"<>\\]+$/.test(v), hint: 'an https URL' },
};

/** Replaces `${{NAME}}` placeholders; every one must be set and valid. Returns JSON text. */
export function renderManifest(template: string, env: NodeJS.ProcessEnv): string {
  const problems: string[] = [];
  const out = template.replace(/\$\{\{([A-Z_]+)\}\}/g, (_m, name: string) => {
    const rule = RULES[name];
    const value = env[name];
    if (rule === undefined) {
      problems.push(`${name}: unknown placeholder`);
      return '';
    }
    if (value === undefined || !rule.test(value)) {
      problems.push(`${name}: must be ${rule.hint}`);
      return '';
    }
    return value;
  });
  if (problems.length > 0)
    throw new Error(
      `Cannot render the Teams manifest:\n  - ${[...new Set(problems)].join('\n  - ')}`,
    );
  return `${JSON.stringify(JSON.parse(out), null, 2)}\n`;
}
