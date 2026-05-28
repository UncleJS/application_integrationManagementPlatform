import type { Connector } from "../types.ts";
import { RestConnector } from "./RestConnector.ts";
import { WebhookConnector } from "./WebhookConnector.ts";
import { SoapConnector, GraphQLConnector, SftpConnector, MqConnector, DbConnector } from "./NotImplemented.ts";

const REG: Record<string, Connector> = {
  rest: RestConnector,
  webhook: WebhookConnector,
  soap: SoapConnector,
  graphql: GraphQLConnector,
  file_sftp: SftpConnector,
  message_queue: MqConnector,
  db: DbConnector,
};

export function connectorFor(mechanism: string): Connector {
  const c = REG[mechanism];
  if (!c) throw new Error(`unknown mechanism: ${mechanism}`);
  return c;
}
