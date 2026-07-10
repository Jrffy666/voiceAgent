import type { NotificationSender } from "../adapters/notifications/notificationSender";
import type { NotificationDeliveryRepository } from "../db/repositoryContracts";
import { nowChinaTimeText } from "../domain/fields";

export interface NotificationQueueMessage {
  notificationId: string;
}

export async function deliverQueuedNotification(input: {
  repository: NotificationDeliveryRepository;
  sender: NotificationSender;
  notificationId: string;
  retryDelaySeconds?: number;
}): Promise<"sent" | "retry" | "ignored"> {
  const notification = await input.repository.claimNotificationForDelivery({
    notificationId: input.notificationId,
    retryDelaySeconds: input.retryDelaySeconds,
  });
  if (!notification) return "ignored";

  try {
    const result = await input.sender.send({ message: notification.message });
    await input.repository.updateNotificationStatus({
      notificationId: notification.notification_id,
      status: result.status,
      failureReason: result.failureReason ?? null,
      sentAt: result.status === "sent" ? (result.sentAt ?? nowChinaTimeText()) : null,
    });
    return result.status === "sent" ? "sent" : "retry";
  } catch (error) {
    await input.repository.updateNotificationStatus({
      notificationId: notification.notification_id,
      status: "failed",
      failureReason: error instanceof Error ? error.message : "Notification delivery failed",
      sentAt: null,
    });
    return "retry";
  }
}
