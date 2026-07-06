import { config } from "../../config";
import { LocalConsoleSender } from "./localConsoleSender";
import type { NotificationSender } from "./notificationSender";
import { WeComWebhookSender } from "./wecomWebhookSender";

export function createNotificationSender(): NotificationSender {
  switch (config.notificationChannel) {
    case "local_console":
      return new LocalConsoleSender();
    case "wecom_webhook":
      return new WeComWebhookSender(config.wecomWebhookUrl);
    default:
      return new LocalConsoleSender();
  }
}

export type { NotificationSender, NotificationSendResult } from "./notificationSender";
