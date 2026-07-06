import { nowChinaTimeText } from "../../domain/fields";
import type { NotificationSendInput, NotificationSendResult, NotificationSender } from "./notificationSender";

export class LocalConsoleSender implements NotificationSender {
  readonly channel = "local_console";

  async send(input: NotificationSendInput): Promise<NotificationSendResult> {
    console.log(`[local_console notification]\n${input.message}`);
    return {
      status: "sent",
      sentAt: nowChinaTimeText(),
    };
  }
}
