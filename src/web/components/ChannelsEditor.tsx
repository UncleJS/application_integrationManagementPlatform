// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Repeatable list of a user's contact channels: a type picked from the fixed
// channel list, a handle, and one optional primary channel. Used by
// Admin › Users and by the project People form.
import React, { useId } from "react";
import { Button, Input, Select } from "./ui.tsx";
import { CHANNEL_TYPE, CHANNEL_TYPE_LABEL, type ChannelType } from "../../shared/enums.ts";

export interface ChannelValue { type: ChannelType; handle: string; primary: boolean }

/** Channels as the API expects them: empty handles dropped, at most one primary. */
export function cleanChannels(list: unknown): ChannelValue[] {
  if (!Array.isArray(list)) return [];
  const out = list
    .map((c: any) => ({ type: c?.type as ChannelType, handle: String(c?.handle ?? "").trim(), primary: !!c?.primary }))
    .filter((c) => c.handle !== "" && (CHANNEL_TYPE as readonly string[]).includes(c.type));
  let seen = false;
  for (const c of out) { if (c.primary && seen) c.primary = false; if (c.primary) seen = true; }
  return out;
}

export const channelLabel = (t: string | null | undefined): string =>
  t ? (CHANNEL_TYPE_LABEL as Record<string, string>)[t] ?? t : "";

/** "Slack: @ada" for the primary (or first) channel, or "". */
export function primaryChannel(list: unknown): string {
  if (!Array.isArray(list) || list.length === 0) return "";
  const c = list.find((x: any) => x?.primary) ?? list[0];
  return `${channelLabel(c.type)}: ${c.handle}`;
}

export function ChannelsEditor({ value, onChange, disabled, labelledBy }: {
  value: ChannelValue[];
  onChange: (v: ChannelValue[]) => void;
  disabled?: boolean;
  labelledBy?: string;
}): JSX.Element {
  const base = useId();
  const rows = value ?? [];
  const update = (i: number, patch: Partial<ChannelValue>) =>
    onChange(rows.map((c, j) => {
      if (patch.primary && j !== i) return { ...c, primary: false };
      return j === i ? { ...c, ...patch } : c;
    }));

  return (
    <div role="group" aria-labelledby={labelledBy} className="space-y-2">
      {rows.length === 0 && <p className="text-xs text-secondary">No channels.</p>}
      {rows.map((c, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <Select aria-label={`Channel ${i + 1} type`} value={c.type} disabled={disabled} className="w-40"
            onChange={(e) => update(i, { type: e.target.value as ChannelType })}>
            {CHANNEL_TYPE.map((t) => <option key={t} value={t}>{CHANNEL_TYPE_LABEL[t]}</option>)}
          </Select>
          <Input aria-label={`Channel ${i + 1} handle`} value={c.handle} disabled={disabled} className="min-w-40 flex-1"
            placeholder="Handle, number or address" maxLength={255}
            onChange={(e) => update(i, { handle: e.target.value })} />
          <label className="flex items-center gap-1 text-xs text-foreground">
            <input type="radio" name={`${base}-primary`} checked={c.primary} disabled={disabled}
              onChange={() => update(i, { primary: true })} />
            Primary
          </label>
          <Button type="button" variant="ghost" disabled={disabled} aria-label={`Remove channel ${i + 1}`}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}>Remove</Button>
        </div>
      ))}
      <Button type="button" variant="secondary" disabled={disabled || rows.length >= 20}
        onClick={() => onChange([...rows, { type: "slack", handle: "", primary: rows.length === 0 }])}>
        Add channel
      </Button>
    </div>
  );
}
