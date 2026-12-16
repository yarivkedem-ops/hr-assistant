import type { AdaptiveCard } from './cards';
import { cardToText, type CardAction } from './render-text';
import type { TeamsBot } from './bot';

/**
 * Local Teams emulator: plays a personal chat against the bot core with synthetic users,
 * the way the Teams client would (messages, card clicks with input values). No network.
 */
export class TeamsEmulator {
  readonly #bot: TeamsBot;
  readonly #tokenFor: (persona: string) => Promise<string>;
  #seq = 0;
  persona: string;
  locale: 'he-IL' | 'en-US';
  conversationType = 'personal';
  /** The last card shown, whose actions can be clicked. */
  last: AdaptiveCard | undefined;

  constructor(
    bot: TeamsBot,
    tokenFor: (persona: string) => Promise<string>,
    persona = 'noa',
    locale: 'he-IL' | 'en-US' = 'en-US',
  ) {
    this.#bot = bot;
    this.#tokenFor = tokenFor;
    this.persona = persona;
    this.locale = locale;
  }

  #correlationId(): string {
    this.#seq += 1;
    return `emulator-${String(this.#seq).padStart(6, '0')}`;
  }

  async say(text: string): Promise<AdaptiveCard> {
    const res = await this.#bot.handle({
      activity: {
        type: 'message',
        text,
        locale: this.locale,
        conversationType: this.conversationType,
      },
      userToken: await this.#tokenFor(this.persona),
      correlationId: this.#correlationId(),
    });
    this.last = res.cards[0];
    if (this.last === undefined) throw new Error('bot returned no card');
    return this.last;
  }

  /** Clicks the first action of the last card whose title or verb matches, with inputs. */
  async click(
    match: number | string | ((a: CardAction) => boolean),
    inputs: Record<string, string> = {},
  ): Promise<AdaptiveCard> {
    if (this.last === undefined) throw new Error('no card to click');
    const { actions } = cardToText(this.last);
    // By position (0-based), by title or verb, or by predicate.
    const action =
      typeof match === 'number'
        ? actions[match]
        : actions.find(
            typeof match === 'string'
              ? (a: CardAction) => a.title === match || a.verb === match
              : match,
          );
    if (action?.verb === undefined)
      throw new Error(`no clickable action matching ${String(match)}`);
    const res = await this.#bot.handle({
      activity: {
        type: 'invoke',
        name: 'adaptiveCard/action',
        locale: this.locale,
        conversationType: this.conversationType,
        // Teams merges the card's input values into the action data.
        action: { verb: action.verb, data: { ...action.data, ...inputs } },
      },
      userToken: await this.#tokenFor(this.persona),
      correlationId: this.#correlationId(),
    });
    this.last = res.cards[0];
    if (this.last === undefined) throw new Error('bot returned no card');
    return this.last;
  }

  text(card: AdaptiveCard | undefined = this.last): string {
    return card === undefined ? '' : cardToText(card).lines.join('\n');
  }
}
