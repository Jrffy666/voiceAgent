import { nowChinaTimeText } from "../../domain/fields";
import type { NotificationSendInput, NotificationSendResult, NotificationSender } from "./notificationSender";

interface WeComWebhookResponse {
  errcode?: number;
  errmsg?: string;
}

export class WeComWebhookSender implements NotificationSender {
  readonly channel = "wecom_webhook";

  constructor(private readonly webhookUrl: string) {}

  async send(input: NotificationSendInput): Promise<NotificationSendResult> {
    if (!this.webhookUrl.trim()) {
      return {
        status: "failed",
        failureReason: "WECOM_WEBHOOK_URL is required when NOTIFICATION_CHANNEL=wecom_webhook",
      };
    }

    try {
      const response = await fetch(this.webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify({
          msgtype: "text",
          text: {
            content: input.message,
          },
        }),
        signal: AbortSignal.timeout(5000),
      });

      const rawBody = await response.text();
      const body = parseWeComResponse(rawBody);

      if (!response.ok) {
        return {
          status: "failed",
          failureReason: `WeCom webhook HTTP ${response.status}: ${body.errmsg ?? rawBody.slice(0, 200)}`,
        };
      }
      if (body.errcode !== 0) {
        return {
          status: "failed",
          failureReason: `WeCom webhook error ${body.errcode ?? "unknown"}: ${body.errmsg ?? rawBody.slice(0, 200)}`,
        };
      }

      return {
        status: "sent",
        sentAt: nowChinaTimeText(),
      };
    } catch (error) {
      return {
        status: "failed",
        failureReason: error instanceof Error ? error.message : "WeCom webhook request failed",
      };
    }
  }
}

function parseWeComResponse(rawBody: string): WeComWebhookResponse {
  try {
    return JSON.parse(rawBody) as WeComWebhookResponse;
  } catch {
    return {
      errmsg: rawBody,
    };
  }
}
