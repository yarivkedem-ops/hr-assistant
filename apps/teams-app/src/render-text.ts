import type { AdaptiveCard, CardElement } from './cards';

export interface CardAction {
  readonly title: string;
  readonly verb?: string;
  readonly data?: Record<string, unknown>;
  readonly url?: string;
}

/** Flattens a card to plain text lines and its clickable actions (emulator, tests). */
export function cardToText(card: AdaptiveCard): {
  lines: string[];
  inputs: string[];
  actions: CardAction[];
} {
  const lines: string[] = [];
  const inputs: string[] = [];
  const actions: CardAction[] = [];
  const visitAction = (a: CardElement): void => {
    actions.push({
      title: String(a['title']),
      ...(typeof a['verb'] === 'string' ? { verb: a['verb'] } : {}),
      ...(typeof a['data'] === 'object' && a['data'] !== null
        ? { data: a['data'] as Record<string, unknown> }
        : {}),
      ...(typeof a['url'] === 'string' ? { url: a['url'] } : {}),
    });
  };
  const visit = (e: CardElement): void => {
    switch (e['type']) {
      case 'TextBlock':
        lines.push(String(e['text']));
        break;
      case 'FactSet':
        for (const f of e['facts'] as { title: string; value: string }[])
          lines.push(`${f.title}: ${f.value}`);
        break;
      case 'Container':
        for (const i of e['items'] as CardElement[]) visit(i);
        break;
      case 'ActionSet':
        for (const a of e['actions'] as CardElement[]) visitAction(a);
        break;
      default:
        if (typeof e['id'] === 'string') {
          inputs.push(`${e['id']}${typeof e['value'] === 'string' ? `=${e['value']}` : ''}`);
        }
    }
  };
  for (const e of card.body) visit(e);
  for (const a of card.actions ?? []) visitAction(a);
  return { lines, inputs, actions };
}
