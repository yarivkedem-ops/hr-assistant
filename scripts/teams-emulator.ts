/**
 * LOCAL TEAMS EMULATOR — synthetic people, Mock HRIS, Mock AI, in-memory stores.
 * Plays a personal chat with the bot core in the terminal. No network, no database.
 *
 *   npm run teams:emulate
 *
 * Type a message, or a command:
 *   /as <noa|daniel|eitan|ronit|maya|ben|hila|asaf|guest>   switch user
 *   /lang <he|en>        switch Teams locale         /group   toggle group chat
 *   /click <n> [field=value …]   click action n of the last card, with input values
 *   /notify              deliver pending notifications      /quit
 */
import { createInterface } from 'node:readline';
import { cardToText, type AdaptiveCard } from '@hr/teams-app';
import { PERSONAS, teamsHarness } from '../tests/helpers/teams';

const out = (s: string): void => {
  process.stdout.write(`${s}\n`);
};

function show(card: AdaptiveCard): void {
  const { lines, inputs, actions } = cardToText(card);
  out('┌──────────────────────────────────────────────');
  for (const l of lines) out(`│ ${l.replaceAll('\n', '\n│ ')}`);
  if (inputs.length > 0) out(`│ inputs: ${inputs.join(', ')}`);
  actions.forEach((a, i) => {
    out(`│ [${String(i + 1)}] ${a.title}${a.url === undefined ? '' : ` → ${a.url}`}`);
  });
  out('└──────────────────────────────────────────────');
}

async function main(): Promise<void> {
  // Uses today's date (the Mock HRIS seed is written around December 2026).
  const h = await teamsHarness({ now: () => new Date(), hrScopes: ['dept-ops'] });
  const em = h.emulator('noa', 'en-US');
  const rl = createInterface({ input: process.stdin });
  out('HR Assistant — Teams emulator (DEMO DATA). Personas: ' + Object.keys(PERSONAS).join(', '));
  out('HR_SCOPES_DEMO is simulated as dept-ops for maya. Type /quit to exit.');
  const prompt = (): void => {
    process.stdout.write(
      `${em.persona}@${em.locale}${em.conversationType === 'personal' ? '' : ' (group)'}> `,
    );
  };
  prompt();
  for await (const raw of rl) {
    const line = raw.trim();
    if (line === '/quit') break;
    if (line !== '') out(line);
    try {
      if (line.startsWith('/as ')) em.persona = line.slice(4).trim();
      else if (line.startsWith('/lang ')) em.locale = line.endsWith('he') ? 'he-IL' : 'en-US';
      else if (line === '/group')
        em.conversationType = em.conversationType === 'personal' ? 'groupChat' : 'personal';
      else if (line === '/notify') {
        const n = await h.dispatch();
        out(`${String(n)} notification(s):`);
        for (const x of h.sink.delivered.splice(0)) {
          out(
            `  ${x.eventType} → ${x.recipient.kind === 'employee' ? x.recipient.employeeId : `HR:${x.recipient.scope}`} (${x.leaveRequestId ?? x.draftId ?? ''})`,
          );
        }
      } else if (line.startsWith('/click ')) {
        const [n, ...pairs] = line.slice(7).trim().split(/\s+/);
        const inputs = Object.fromEntries(pairs.map((p) => p.split('=') as [string, string]));
        show(await em.click(Number(n) - 1, inputs));
      } else if (line !== '') show(await em.say(line));
    } catch (err) {
      out(`error: ${err instanceof Error ? err.message : 'failed'}`);
    }
    prompt();
  }
  rl.close();
  out('');
}

void main();
