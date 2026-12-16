import { randomUUID } from 'node:crypto';
import type { HRISProvider } from '@hr/hris';
import type { NotificationSink, PendingNotification, Recipient } from '@hr/notifications';
import { notificationCard, type AdaptiveCard } from './cards';
import type { Locale } from './i18n';

/**
 * Delivers a card to a person or an HR queue in Teams (proactive message). Implemented by
 * the Teams SDK adapter (stored conversation references; blocker B4). It picks the
 * recipient's locale and must de-duplicate by `eventId` (the outbox is at-least-once).
 */
export interface ProactiveMessenger {
  send(
    recipient: Recipient,
    eventId: string,
    render: (locale: Locale) => AdaptiveCard,
  ): Promise<'sent' | 'no_conversation'>;
}

/**
 * Outbox → Teams. The card is built from IDs and dates only. Dates are read from the HRIS
 * by request ID (recipients were chosen by the leave service: the owner or the approver).
 */
export class TeamsNotificationSink implements NotificationSink {
  readonly name = 'teams';
  readonly #messenger: ProactiveMessenger;
  readonly #hris: HRISProvider;

  constructor(options: { messenger: ProactiveMessenger; hris: HRISProvider }) {
    this.#messenger = options.messenger;
    this.#hris = options.hris;
  }

  async deliver(n: PendingNotification): Promise<void> {
    let dates: { start: string; end: string } | undefined;
    if (n.leaveRequestId !== undefined) {
      const r = await this.#hris.getLeaveRequest(n.leaveRequestId, {
        correlationId: n.correlationId,
      });
      if (!r.ok && r.retryable) throw new Error('hris_unavailable');
      if (r.ok) dates = { start: r.data.startDate, end: r.data.endDate };
    }
    const outcome = await this.#messenger.send(n.recipient, n.eventId, (locale) =>
      notificationCard(
        { locale, actionId: randomUUID() },
        { eventType: n.eventType, leaveRequestId: n.leaveRequestId, dates },
      ),
    );
    // No conversation yet (the person never opened the app): retried with backoff.
    if (outcome === 'no_conversation') throw new Error('no_conversation');
  }
}
