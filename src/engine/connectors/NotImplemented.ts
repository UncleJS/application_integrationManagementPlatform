// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import type { Connector } from "../types.ts";

// Placeholder connectors for the mechanisms the v1 build does not yet ship.
// They satisfy the Connector interface so the platform stays generic: a project
// can reference them and CRUD will work; only run() trips the NotImplemented
// branch with a clear error.

function unimpl(name: string): Connector {
  return {
    name,
    validateConfig: async () => ({ ok: false, errors: [`${name} connector is not yet implemented in this build`] }),
    preflight: async () => ({ ok: false, detail: `${name} connector not implemented` }),
    extract: async function* () { throw new Error(`${name} connector not implemented`); },
    load: async () => ({ status: "failed", error: `${name} connector not implemented` }),
  };
}

export const SoapConnector = unimpl("soap");
export const GraphQLConnector = unimpl("graphql");
export const SftpConnector = unimpl("file_sftp");
export const MqConnector = unimpl("message_queue");
export const DbConnector = unimpl("db");
