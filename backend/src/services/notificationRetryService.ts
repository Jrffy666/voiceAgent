import type { NotificationSender } from "../adapters/notifications/notificationSender";
import { nowChinaTimeText } from "../domain/fields";
import type { GuardNotificationRow, NotificationStatus } from "../types";

export interface NotificationRetryRepository {
  claimRetryableNotifications(input: {
    channel: string;
    limit?: number;
    retryDelaySeconds?: number;
  }): Promise<GuardNotificationRow[]>;
  updateNotificationStatus(input: {
    notificationId: string;
    status: NotificationStatus;
    failureReason?: string | null;
    sentAt?: string | null;
  }): Promise<GuardNotificationRow>;
}

export interface NotificationRetryLogger {
  info(input: object, message?: string): void;
  warn(input: object, message?: string): void;
  error(input: object, message?: string): void;
}

export async function retryDueNotifications(input: {
  repository: NotificationRetryRepository;
  notificationSender: NotificationSender;
  limit?: number;
  retryDelaySeconds?: number;
  logger?: NotificationRetryLogger;
}): Promise<number> {
  const notifications = await input.repository.claimRetryableNotifications({
    channel: input.notificationSender.channel,
    limit: input.limit,
    retryDelaySeconds: input.retryDelaySeconds,
  });

  for (const notification of notifications) {
    try {
      const sendResult = await input.notificationSender.send({
        message: notification.message,
      });
      await input.repository.updateNotificationStatus({
        notificationId: notification.notification_id,
        status: sendResult.status,
        failureReason: sendResult.failureReason ?? null,
        sentAt: sendResult.status === "sent" ? (sendResult.sentAt ?? nowChinaTimeText()) : null,
      });
    } catch (error) {
      input.logger?.error(
        {
          notification_id: notification.notification_id,
          error: error instanceof Error ? error.message : String(error),
        },
        "notification retry failed",
      );
    }
  }

  if (notifications.length > 0) {
    input.logger?.info({ count: notifications.length }, "notification retry batch finished");
  }

  return notifications.length;
}
