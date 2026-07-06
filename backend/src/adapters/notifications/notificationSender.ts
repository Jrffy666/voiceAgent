export interface NotificationSendInput {
  message: string;
}

export interface NotificationSendResult {
  status: "sent" | "failed";
  failureReason?: string | null;
  sentAt?: string | null;
}

export interface NotificationSender {
  readonly channel: string;
  send(input: NotificationSendInput): Promise<NotificationSendResult>;
}
