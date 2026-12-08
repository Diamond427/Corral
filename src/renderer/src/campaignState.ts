import { useEffect, useState } from 'react'
import { programActions } from '../../shared/functionTree'
import {
  cellKey,
  type Action,
  type AppConfig,
  type Campaign,
  type CampaignCell,
  type CampaignColumn,
  type CampaignTable,
  type Check,
  type DeviceConfig
} from '../../shared/types'
import { api } from './api'

const SELECTED_KEY = 'jm.campaign'

/** What a table shows: rows whose device exists, columns whose check or action exists (and text columns). */
export function visible(table: CampaignTable, config: AppConfig, actions: Action[]) {
  const rows = table.deviceIds
    .map((id) => config.devices.find((d) => d.id === id))
    .filter((d): d is DeviceConfig => !!d)
  const target = (col: CampaignColumn): Check | Action | undefined =>
    col.kind === 'check'
      ? config.checks.find((c) => c.id === col.refId)
      : col.kind === 'action'
        ? actions.find((a) => a.id === col.refId)
        : undefined
  const columns = table.columns.filter((c) => c.kind === 'input' || target(c))
  const runnable = columns.filter((c) => c.kind !== 'input')
  const states = rows.flatMap((d) => runnable.map((c) => table.cells[cellKey(d.id, c.id)]?.state))
  return { rows, columns, runnable, target, states }
}

export const count = (states: (CampaignCell['state'] | undefined)[], ...wanted: CampaignCell['state'][]): number =>
  states.filter((s) => s && wanted.includes(s)).length

/** Where a campaign stands over all its tables, for the sidebar. */
export function campaignSummary(campaign: Campaign, config: AppConfig) {
  const actions = programActions(config)
  const states = campaign.tables.flatMap((t) => visible(t, config, actions).states)
  const running = count(states, 'queued', 'running') > 0
  const failed = count(states, 'fail', 'error')
  const tables = `${campaign.tables.length} table${campaign.tables.length === 1 ? '' : 's'}`
  const results = states.length > 0 ? ` · ${count(states, 'pass')}/${states.length} passed` : ''
  return {
    running,
    failed,
    text: `${tables}${results}${failed ? ` · ${failed} failed` : ''}${running ? ' · running' : ''}`
  }
}

/** The campaigns, loaded once the vault is unlocked and kept up to date while cells run. */
export function useCampaigns(unlocked: boolean) {
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null)
  useEffect(() => {
    if (!unlocked) return setCampaigns(null)
    void api.getCampaigns().then(setCampaigns)
    const offOne = api.onCampaign((c) => setCampaigns((list) => list && list.map((x) => (x.id === c.id ? c : x))))
    const offAll = api.onCampaignsSaved(setCampaigns)
    return () => {
      offOne()
      offAll()
    }
  }, [unlocked])
  return [campaigns, setCampaigns] as const
}

/** The campaign shown on the page, remembered across restarts. */
export function useSelectedCampaign() {
  const [selectedId, setSelectedId] = useState(() => localStorage.getItem(SELECTED_KEY) ?? '')
  const select = (id: string): void => {
    setSelectedId(id)
    localStorage.setItem(SELECTED_KEY, id)
  }
  return [selectedId, select] as const
}

/** The campaign a selection points at; a deleted one falls back to the first. */
export const selectedCampaign = (campaigns: Campaign[], id: string): Campaign | undefined =>
  campaigns.find((c) => c.id === id) ?? campaigns[0]
