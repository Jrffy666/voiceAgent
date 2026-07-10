import type {
  RecordTelephonyEventInput,
  RecordTelephonyTurnInput,
  StartTelephonyCallInput,
  TelephonyCallRow,
  TelephonyCallStatus,
  TelephonyEventRow,
  TelephonyTurnRow,
} from "./types";

export interface TelephonyRepository {
  startTelephonyCall(
    input: Required<Pick<StartTelephonyCallInput, "provider" | "providerCallId" | "sessionId" | "startedAt">> &
      Pick<StartTelephonyCallInput, "callerNumber" | "calleeNumber"> & {
        callerNumberNormalized?: string | null;
      },
  ): Promise<{ call: TelephonyCallRow; created: boolean }>;
  getTelephonyCall(callId: string): Promise<TelephonyCallRow | null>;
  getTelephonyCallByProvider(provider: string, providerCallId: string): Promise<TelephonyCallRow | null>;
  listTelephonyCalls(options?: {
    limit?: number;
    status?: TelephonyCallStatus;
    callerNumberNormalized?: string;
  }): Promise<TelephonyCallRow[]>;
  recordTelephonyEvent(
    input: Required<
      Pick<RecordTelephonyEventInput, "callId" | "providerEventId" | "eventType" | "occurredAt">
    > &
      Pick<RecordTelephonyEventInput, "hangupCause" | "failureReason"> & {
        rawPayloadJson: string;
      },
  ): Promise<{ call: TelephonyCallRow; event: TelephonyEventRow; created: boolean }>;
  listTelephonyEvents(callId: string): Promise<TelephonyEventRow[]>;
  recordTelephonyTurn(
    input: Required<Pick<RecordTelephonyTurnInput, "callId" | "turnIndex" | "status" | "startedAt">> &
      Omit<RecordTelephonyTurnInput, "callId" | "turnIndex" | "status" | "startedAt">,
  ): Promise<{ turn: TelephonyTurnRow; created: boolean }>;
  listTelephonyTurns(callId: string): Promise<TelephonyTurnRow[]>;
}
